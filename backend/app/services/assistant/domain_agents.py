"""Read-only Domain Tool Modules for the Partner Owner Concierge AI.

All 6 domain modules wrap DigitalMyHotels' existing async service layer under the
caller's verified `TenantContext` and `AsyncSession`. Every query is strictly
read-only, tenant-isolated, PII-safe (encrypted IDs/UPI VPAs never exposed),
and dynamically pruned by `Permission` + `access_mode`.
"""

from __future__ import annotations

import json
from calendar import monthrange
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import Permission
from app.core.tenant import TenantContext
from app.models.booking import Booking, BookingRoom
from app.models.room import Room
from app.repositories.hotels import (
    get_gst_context,
    get_hotel,
    get_or_create_settings,
    gst_mode,
)
from app.schemas.stay import CheckoutDraft
from app.services import (
    attendance,
    bookings,
    expenses,
    guests,
    housekeeping,
    invoices,
    notifications,
    ops,
    payments,
    reports,
    rooms,
    staff,
    stay,
    subscriptions,
)
from app.services.assistant.temporal import TemporalAnchor


def _json_default(obj: Any) -> Any:
    if isinstance(obj, Decimal | UUID):
        return str(obj)
    if hasattr(obj, "isoformat"):
        return obj.isoformat()
    return str(obj)


def _dump(data: Any) -> str:
    return json.dumps(data, default=_json_default, ensure_ascii=True)


def _parse_date(
    raw: str | None,
    fallback: date,
    *,
    anchor: TemporalAnchor | None = None,
    is_end: bool = False,
) -> date:
    if not raw:
        return fallback
    cleaned = raw.strip()
    low = cleaned.lower()
    if anchor is not None:
        if low in ("today", "now"):
            return anchor.hotel_today
        if low == "yesterday":
            return anchor.hotel_yesterday
        if low == "tomorrow":
            return anchor.hotel_tomorrow
        if low in ("month_start", "this_month_start"):
            return anchor.month_start
        if low in ("prev_month_start", "last_month_start"):
            return anchor.prev_month_start
        if low in ("prev_month_end", "last_month_end"):
            return anchor.prev_month_end

    # YYYY-MM -> first or last calendar day of that month
    if len(cleaned) == 7 and cleaned[4] == "-":
        try:
            y_str, m_str = cleaned.split("-")
            y, m = int(y_str), int(m_str)
            day = monthrange(y, m)[1] if is_end else 1
            return date(y, m, day)
        except ValueError:
            return fallback

    try:
        return date.fromisoformat(cleaned[:10])
    except ValueError:
        pass

    for fmt in ("%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(cleaned[:10], fmt).date()
        except ValueError:
            continue
    return fallback


def _date_window(
    from_raw: str | None,
    to_raw: str | None,
    default_from: date,
    default_to: date,
    anchor: TemporalAnchor,
) -> tuple[date, date]:
    f_date = _parse_date(from_raw, default_from, anchor=anchor, is_end=False)
    t_fallback = (
        date(f_date.year, f_date.month, monthrange(f_date.year, f_date.month)[1])
        if from_raw and not to_raw and len(from_raw.strip()) == 7
        else default_to
    )
    t_date = _parse_date(to_raw, t_fallback, anchor=anchor, is_end=True)
    if t_date < f_date:
        t_date = f_date
    return f_date, t_date


def _room_bucket(status: str, arriving_today: bool) -> str:
    if status == "occupied":
        return "occupied"
    if status in ("maintenance", "out_of_service"):
        return "maintenance"
    if status in ("cleaning_required", "cleaning_in_progress", "inspection_required"):
        return "cleaning"
    if status == "reserved" or arriving_today:
        return "reserved"
    return "available"


@dataclass
class ToolExecResult:
    tool_name: str
    domain_label: str
    json_text: str
    cards: list[dict[str, Any]] = field(default_factory=list)
    suggestions: list[str] = field(default_factory=list)


# ── Tool Argument Schemas ────────────────────────────────────────────────────


class RoomsHkInput(BaseModel):
    action: str = Field(
        default="rooms_overview",
        pattern="^(rooms_overview|availability|room_types|housekeeping|maintenance|utilization)$",
    )
    check_in_date: str | None = None
    check_out_date: str | None = None
    from_date: str | None = None
    to_date: str | None = None
    status_filter: str | None = None


class BookingsStayInput(BaseModel):
    action: str = Field(
        default="current_guests",
        pattern="^(current_guests|list_bookings|arrivals_today|overdue_and_missed|guest_lookup)$",
    )
    status: str | None = None
    query: str | None = None
    target_date: str | None = None
    from_date: str | None = None
    to_date: str | None = None


class FinanceGstInput(BaseModel):
    action: str = Field(
        default="payment_summary",
        pattern=(
            "^(payment_summary|revenue_report|checkout_quote|billing_history|"
            "invoices|gst_summary|restaurant_billing)$"
        ),
    )
    booking_number_or_room: str | None = None
    from_date: str | None = None
    to_date: str | None = None


class OpsExpensesInput(BaseModel):
    action: str = Field(
        default="daily_closing",
        pattern="^(daily_closing|shift_handovers|expense_summary|list_expenses)$",
    )
    business_date: str | None = None
    from_date: str | None = None
    to_date: str | None = None
    expense_status: str | None = None


class WorkforceInput(BaseModel):
    action: str = Field(
        default="today_attendance",
        pattern="^(today_attendance|attendance_history|anomalies|leaves|staff_directory)$",
    )
    on_date: str | None = None
    from_date: str | None = None
    to_date: str | None = None
    query: str | None = None


class ConfigAuditInput(BaseModel):
    action: str = Field(
        default="hotel_overview",
        pattern="^(hotel_overview|subscription|notifications|audit_logs)$",
    )
    from_date: str | None = None
    to_date: str | None = None


# ── Domain Executors ─────────────────────────────────────────────────────────


async def _exec_rooms_hk(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    args: RoomsHkInput,
) -> ToolExecResult:
    cards: list[dict[str, Any]] = []
    suggestions: list[str] = []

    if args.action == "availability":
        cin = _parse_date(args.check_in_date, anchor.hotel_today)
        cout = _parse_date(args.check_out_date, cin + timedelta(days=1))
        if cout < cin:
            cout = cin + timedelta(days=1)
        avail_out = await rooms.check_availability(db, tenant, cin, cout)
        avail = avail_out.available
        unavail = avail_out.unavailable
        all_rooms_list, _ = await rooms.list_rooms(db, tenant, limit=200, offset=0)
        r_types, _ = await rooms.list_room_types(db, tenant, include_inactive=True)
        rate_by_type = {rt.id: rt.base_price for rt in r_types}
        cleaning_rooms = [
            {
                "room_number": r.room_number,
                "type": r.room_type_name,
                "floor": r.floor,
                "base_price": rate_by_type.get(r.room_type_id),
                "status": r.status,
            }
            for r in all_rooms_list
            if r.status in ("cleaning_required", "cleaning_in_progress", "inspection_required")
        ]
        ready_avail = [r for r in avail if r.status == "available"]
        cards.append(
            {
                "kind": "room_carousel",
                "title": f"Available Rooms ({cin.isoformat()} to {cout.isoformat()})",
                "data": {
                    "items": [
                        {
                            "room_id": str(r.id),
                            "room_number": r.room_number,
                            "room_type": r.room_type_name,
                            "floor": r.floor,
                            "rate": str(r.room_type_base_price),
                            "hourly_rate": (
                                str(r.room_type_hourly_rate) if r.room_type_hourly_rate else None
                            ),
                            "status": r.status,
                            "bucket": _room_bucket(r.status, False),
                            "deep_link": "/checkin" if r.status == "available" else "/housekeeping",
                        }
                        for r in avail[:10]
                    ]
                },
            }
        )
        suggestions = ["Show rooms needing cleaning", "Show today's arrivals"]
        return ToolExecResult(
            tool_name="rooms_hk_domain",
            domain_label="Rooms & Availability",
            cards=cards,
            suggestions=suggestions,
            json_text=_dump(
                {
                    "check_in": cin,
                    "check_out": cout,
                    "ready_available_count": len(ready_avail),
                    "total_bookable_count": len(avail),
                    "cleaning_queue_count": len(cleaning_rooms),
                    "cleaning_rooms": cleaning_rooms,
                    "unavailable_count": len(unavail),
                    "available_rooms": [
                        {
                            "room_number": r.room_number,
                            "type": r.room_type_name,
                            "floor": r.floor,
                            "base_price": r.room_type_base_price,
                            "hourly_rate": r.room_type_hourly_rate,
                            "status": r.status,
                        }
                        for r in avail[:25]
                    ],
                    "unavailable_sample": [
                        {
                            "room_number": u.room_number,
                            "reason": u.unavailable_reason,
                            "occupied_until": u.occupied_until,
                        }
                        for u in unavail[:10]
                    ],
                }
            ),
        )

    if args.action == "room_types":
        types, _ = await rooms.list_room_types(db, tenant)
        return ToolExecResult(
            tool_name="rooms_hk_domain",
            domain_label="Room Types & Tariffs",
            json_text=_dump(
                {
                    "room_types": [
                        {
                            "name": rt.name,
                            "code": rt.code,
                            "base_price": rt.base_price,
                            "extra_guest_price": rt.extra_guest_price,
                            "hourly_rate": rt.hourly_rate,
                            "max_occupancy": rt.max_occupancy,
                        }
                        for rt in types
                    ]
                }
            ),
        )

    if args.action == "housekeeping":
        tasks = await housekeeping.list_tasks(db, tenant)
        if args.from_date or args.to_date:
            f_date, t_date = _date_window(
                args.from_date,
                args.to_date,
                anchor.prev_month_start,
                anchor.hotel_today,
                anchor,
            )
            tasks = [
                tk
                for tk in tasks
                if tk.created_at and f_date <= tk.created_at.date() <= t_date
            ]
        pending_tasks = [t for t in tasks if t.status != "completed"]
        return ToolExecResult(
            tool_name="rooms_hk_domain",
            domain_label="Housekeeping Queue",
            suggestions=["Show available rooms tonight", "Show maintenance issues"],
            json_text=_dump(
                {
                    "pending_count": len(pending_tasks),
                    "total_task_history": len(tasks),
                    "pending_tasks": [
                        {
                            "room_number": t.room_number,
                            "status": t.status,
                            "notes": t.notes,
                            "created_at": t.created_at,
                        }
                        for t in pending_tasks[:40]
                    ],
                }
            ),
        )

    if args.action == "maintenance":
        recs = await housekeeping.list_maintenance(db, tenant)
        open_recs = [r for r in recs if r.status in ("open", "in_progress")]
        return ToolExecResult(
            tool_name="rooms_hk_domain",
            domain_label="Maintenance Records",
            json_text=_dump(
                {
                    "open_count": len(open_recs),
                    "records": [
                        {
                            "room_id": r.room_id,
                            "reason": r.reason,
                            "status": r.status,
                            "expected_completion": r.expected_completion,
                        }
                        for r in recs[:15]
                    ],
                }
            ),
        )

    if args.action == "utilization":
        f_date, t_date = _date_window(
            args.from_date, args.to_date, anchor.month_start, anchor.hotel_today, anchor
        )
        util = await reports.room_utilization(db, tenant, f_date, t_date)
        return ToolExecResult(
            tool_name="rooms_hk_domain",
            domain_label="Room Utilization",
            json_text=_dump(util.model_dump()),
        )

    # Default: rooms_overview
    room_list, total = await rooms.list_rooms(
        db, tenant, status=args.status_filter, limit=200, offset=0
    )
    r_types, _ = await rooms.list_room_types(db, tenant, include_inactive=True)
    rate_by_type = {rt.id: rt.base_price for rt in r_types}
    buckets: dict[str, int] = {
        "available": 0,
        "occupied": 0,
        "reserved": 0,
        "cleaning": 0,
        "maintenance": 0,
    }
    carousel_items: list[dict[str, Any]] = []
    summary_rows: list[dict[str, Any]] = []
    for r in room_list:
        b = _room_bucket(r.status, r.arriving_today)
        buckets[b] += 1
        base_rate = rate_by_type.get(r.room_type_id)
        summary_rows.append(
            {
                "room_number": r.room_number,
                "type": r.room_type_name,
                "bucket": b,
                "status": r.status,
                "rate": base_rate,
                "guest": r.current_guest_name,
                "arriving_today": r.arriving_today,
                "departing_today": r.departing_today,
                "next_booking_date": r.next_booking_date,
            }
        )
        if b in ("available", "cleaning", "reserved") and len(carousel_items) < 8:
            carousel_items.append(
                {
                    "room_id": str(r.id),
                    "room_number": r.room_number,
                    "room_type": r.room_type_name,
                    "floor": r.floor,
                    "rate": str(base_rate) if base_rate is not None else "0",
                    "status": r.status,
                    "bucket": b,
                    "deep_link": f"/rooms?filter={b}",
                }
            )
    if carousel_items:
        cards.append(
            {
                "kind": "room_carousel",
                "title": "Live Room Floor",
                "data": {"items": carousel_items},
            }
        )
    return ToolExecResult(
        tool_name="rooms_hk_domain",
        domain_label="Live Room Status",
        cards=cards,
        suggestions=["Check walk-in availability tonight", "Show housekeeping tasks"],
        json_text=_dump({"total_rooms": total, "buckets": buckets, "rooms": summary_rows[:35]}),
    )


async def _exec_bookings_stay(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    args: BookingsStayInput,
) -> ToolExecResult:
    cards: list[dict[str, Any]] = []

    if args.action == "current_guests":
        guests_list, total = await stay.list_current_guests(
            db, tenant, query=args.query, limit=50, offset=0
        )
        items = [
            {
                "booking_id": str(g.booking_id),
                "booking_number": g.booking_number,
                "guest_name": g.primary_guest_name,
                "rooms": ", ".join(g.rooms),
                "check_out_date": g.check_out_date.isoformat(),
                "due_amount": str(g.due_amount),
                "payment_status": g.payment_status,
                "deep_link": f"/current-guests?q={g.booking_number}",
            }
            for g in guests_list[:8]
        ]
        if items:
            cards.append(
                {
                    "kind": "bookings_list",
                    "title": f"In-House Guests ({total})",
                    "data": {"items": items},
                }
            )
        return ToolExecResult(
            tool_name="bookings_stay_domain",
            domain_label="In-House Guests",
            cards=cards,
            suggestions=["Show guests with pending dues", "Who is arriving today?"],
            json_text=_dump(
                {
                    "total_in_house": total,
                    "guests": [g.model_dump() for g in guests_list[:25]],
                }
            ),
        )

    if args.action == "arrivals_today":
        if args.target_date:
            t_date = _parse_date(args.target_date, anchor.hotel_today, anchor=anchor)
            if t_date != anchor.hotel_today:
                statuses = (
                    ("confirmed", "pending")
                    if t_date > anchor.hotel_today
                    else (
                        "pending",
                        "confirmed",
                        "checked_in",
                        "checked_out",
                        "no_show",
                        "cancelled",
                    )
                )
                matching = list(
                    (
                        await db.execute(
                            select(Booking)
                            .where(
                                Booking.hotel_id == tenant.require_hotel(),
                                Booking.check_in_date == t_date,
                                Booking.status.in_(statuses),
                            )
                            .order_by(Booking.created_at.asc())
                            .limit(50)
                        )
                    )
                    .scalars()
                    .all()
                )
                b_outs = await bookings.to_out_many(db, matching[:30])
                return ToolExecResult(
                    tool_name="bookings_stay_domain",
                    domain_label=f"Bookings Check-In ({t_date.isoformat()})",
                    suggestions=["Show today's arrivals", "Check available rooms tonight"],
                    json_text=_dump(
                        {
                            "target_date": t_date,
                            "expected_count": len(matching),
                            "arrivals": [b.model_dump() for b in b_outs],
                        }
                    ),
                )
        arr = await reports.arrivals_today(db, tenant)
        return ToolExecResult(
            tool_name="bookings_stay_domain",
            domain_label="Today's Arrivals",
            suggestions=["Show current in-house guests", "Check available rooms tonight"],
            json_text=_dump(arr.model_dump()),
        )

    if args.action == "overdue_and_missed":
        # Overdue in-house + confirmed past-due arrivals
        inhouse, _ = await stay.list_current_guests(db, tenant, limit=100, offset=0)
        overdue = [g.model_dump() for g in inhouse if g.check_out_date < anchor.hotel_today]
        confirmed, _ = await bookings.list_bookings(
            db, tenant, status="confirmed", limit=50, offset=0
        )
        missed_raw = [b for b in confirmed if b.check_in_date <= anchor.hotel_today][:15]
        missed_outs = await bookings.to_out_many(db, missed_raw)
        missed = [b.model_dump() for b in missed_outs]
        return ToolExecResult(
            tool_name="bookings_stay_domain",
            domain_label="Overdue & Pending Arrivals",
            json_text=_dump(
                {
                    "hotel_today": anchor.hotel_today,
                    "overdue_checkouts": overdue[:15],
                    "pending_today_or_past_arrivals": missed,
                }
            ),
        )

    if args.action == "guest_lookup":
        g_list, total = await guests.list_guests(
            db, tenant, query=args.query, limit=25, offset=0
        )
        return ToolExecResult(
            tool_name="bookings_stay_domain",
            domain_label="Guest Directory",
            json_text=_dump(
                {
                    "total_matching": total,
                    "guests": [
                        {
                            "id": g.id,
                            "full_name": g.full_name,
                            "phone": g.normalized_phone,
                            "id_proof_type": g.id_proof_type,
                            "id_last4": g.id_last4,
                            "country": g.country,
                            "city": g.city,
                            "state": g.state,
                        }
                        for g in g_list[:20]
                    ],
                }
            ),
        )

    # list_bookings
    b_from: date | None = None
    b_to: date | None = None
    if args.from_date or args.to_date:
        b_from, b_to = _date_window(
            args.from_date, args.to_date, anchor.prev_month_start, anchor.hotel_today, anchor
        )
    b_list, total = await bookings.list_bookings(
        db,
        tenant,
        status=args.status,
        query=args.query,
        from_date=b_from,
        to_date=b_to,
        limit=40,
        offset=0,
    )
    b_outs = await bookings.to_out_many(db, b_list)
    items = [
        {
            "booking_id": str(b.id),
            "booking_number": b.booking_number,
            "guest_name": b.primary_guest_name or "Guest",
            "rooms": ", ".join(r.room_number for r in b.rooms if r.is_current),
            "check_out_date": b.check_out_date.isoformat(),
            "due_amount": str(b.due_amount),
            "payment_status": b.payment_status,
            "deep_link": (
                f"/current-guests?q={b.booking_number}"
                if b.status == "checked_in"
                else f"/advance-bookings?q={b.booking_number}"
            ),
        }
        for b in b_outs[:6]
    ]
    if items:
        cards.append(
            {
                "kind": "bookings_list",
                "title": f"Bookings ({total})",
                "data": {"items": items},
            }
        )
    return ToolExecResult(
        tool_name="bookings_stay_domain",
        domain_label="Bookings Lookup",
        cards=cards,
        json_text=_dump({"total": total, "bookings": [b.model_dump() for b in b_outs[:20]]}),
    )


async def _find_booking_for_quote(
    db: AsyncSession, tenant: TenantContext, key: str
) -> Booking | None:
    hotel_id = tenant.require_hotel()
    cleaned = key.strip()
    # 1. Exact booking_number match
    b = (
        await db.execute(
            select(Booking).where(
                Booking.hotel_id == hotel_id,
                Booking.booking_number.ilike(cleaned),
            )
        )
    ).scalar_one_or_none()
    if b is not None:
        return b

    # 2. Active checked-in room number match (e.g. "204")
    room_digits = cleaned.upper().replace("ROOM", "").strip()
    b_room = (
        await db.execute(
            select(Booking)
            .join(BookingRoom, BookingRoom.booking_id == Booking.id)
            .join(Room, Room.id == BookingRoom.room_id)
            .where(
                Booking.hotel_id == hotel_id,
                Booking.status == "checked_in",
                BookingRoom.is_current.is_(True),
                Room.room_number.ilike(room_digits),
            )
            .order_by(Booking.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return b_room


async def _exec_finance_gst(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    args: FinanceGstInput,
) -> ToolExecResult:
    cards: list[dict[str, Any]] = []
    f_date, t_date = _date_window(
        args.from_date, args.to_date, anchor.hotel_today, anchor.hotel_today, anchor
    )

    if args.action == "checkout_quote" and args.booking_number_or_room:
        booking = await _find_booking_for_quote(db, tenant, args.booking_number_or_room)
        if booking is None:
            return ToolExecResult(
                tool_name="finance_gst_domain",
                domain_label="Checkout Quote",
                json_text=_dump(
                    {"error": f"No booking or active room matched '{args.booking_number_or_room}'."}
                ),
            )
        quote = await stay.quote_checkout(db, tenant, booking, CheckoutDraft())
        cards.append(
            {
                "kind": "folio_summary",
                "title": f"Checkout Quote · {booking.booking_number}",
                "data": {
                    "booking_id": str(booking.id),
                    "booking_number": booking.booking_number,
                    "due": str(quote["due"]),
                    "final_total": str(quote["final_total"]),
                    "effective_paid": str(quote["effective_paid"]),
                    "gst_amount": str(quote["gst_amount"]),
                    "charges_total": str(quote["charges_total"]),
                    "late_fee": str(quote["late_fee"]),
                    "deep_link": f"/checkout?booking={booking.id}",
                },
            }
        )
        return ToolExecResult(
            tool_name="finance_gst_domain",
            domain_label=f"Folio Quote ({booking.booking_number})",
            cards=cards,
            suggestions=["Show today's payment summary", "List all in-house guests"],
            json_text=_dump({"booking_number": booking.booking_number, "quote": quote}),
        )

    if args.action == "billing_history":
        rows, total, summary = await payments.billing_history(
            db, tenant, from_date=f_date, to_date=t_date, limit=25, offset=0
        )
        return ToolExecResult(
            tool_name="finance_gst_domain",
            domain_label="Billing History",
            json_text=_dump(
                {
                    "total": total,
                    "summary": summary,
                    "rows": [r.model_dump() for r in rows[:20]],
                }
            ),
        )

    if args.action == "invoices":
        inv_from: date | None = None
        inv_to: date | None = None
        if args.from_date or args.to_date:
            inv_from, inv_to = _date_window(
                args.from_date,
                args.to_date,
                anchor.prev_month_start,
                anchor.hotel_today,
                anchor,
            )
        inv_list, total = await invoices.list_invoices(
            db, tenant, from_date=inv_from, to_date=inv_to, limit=40, offset=0
        )
        return ToolExecResult(
            tool_name="finance_gst_domain",
            domain_label="Tax Invoices",
            json_text=_dump(
                {
                    "total": total,
                    "invoices": [
                        {
                            "invoice_number": d["invoice"].invoice_number,
                            "booking_number": d.get("booking_number"),
                            "invoice_date": d["invoice"].invoice_date,
                            "guest_name": d["invoice"].guest_name,
                            "status": d["invoice"].status,
                            "total_amount": d["invoice"].total_amount,
                            "paid_amount": d["invoice"].paid_amount,
                            "due_amount": d["invoice"].due_amount,
                        }
                        for d in inv_list[:20]
                    ],
                }
            ),
        )

    if args.action == "gst_summary":
        gst_rep = await reports.gst_summary(db, tenant, f_date, t_date)
        return ToolExecResult(
            tool_name="finance_gst_domain",
            domain_label="GST Summary",
            json_text=_dump(gst_rep.model_dump()),
        )

    if args.action == "restaurant_billing":
        rest = await reports.restaurant_billing(db, tenant, f_date, t_date)
        return ToolExecResult(
            tool_name="finance_gst_domain",
            domain_label="Restaurant & Food Charges",
            json_text=_dump(rest.model_dump()),
        )

    if args.action == "revenue_report":
        rev = await reports.revenue(db, tenant, f_date, t_date)
        occ = await reports.occupancy(db, tenant, f_date, t_date)
        cards.append(
            {
                "kind": "ops_snapshot",
                "title": f"Revenue & Occupancy ({f_date.isoformat()} to {t_date.isoformat()})",
                "data": {
                    "metrics": [
                        {"label": "Total Revenue", "value": f"Rs. {rev.total_revenue}"},
                        {"label": "Room Revenue", "value": f"Rs. {rev.room_revenue}"},
                        {"label": "Extra Charges", "value": f"Rs. {rev.charge_revenue}"},
                        {"label": "Occupancy", "value": f"{occ.occupancy_percent}%"},
                    ],
                    "deep_link": "/reports",
                },
            }
        )
        return ToolExecResult(
            tool_name="finance_gst_domain",
            domain_label="Revenue & Occupancy Report",
            cards=cards,
            suggestions=["Show payment breakdown (Cash vs UPI)", "Show GST summary this month"],
            json_text=_dump({"revenue": rev.model_dump(), "occupancy": occ.model_dump()}),
        )

    # payment_summary
    summary = await payments.payment_summary(db, tenant, from_date=f_date, to_date=t_date)
    cards.append(
        {
            "kind": "ops_snapshot",
            "title": f"Collections ({f_date.isoformat()} to {t_date.isoformat()})",
            "data": {
                "metrics": [
                    {"label": "Total Collected", "value": f"Rs. {summary['total_collected']}"},
                    {"label": "Cash", "value": f"Rs. {summary['cash']}"},
                    {"label": "UPI", "value": f"Rs. {summary['upi']}"},
                    {"label": "Refunds", "value": f"Rs. {summary['refunds']}"},
                ],
                "deep_link": "/payments",
            },
        }
    )
    return ToolExecResult(
        tool_name="finance_gst_domain",
        domain_label="Payment Collections",
        cards=cards,
        suggestions=["Show today's daily closing balance", "Show GST summary this month"],
        json_text=_dump(summary),
    )


async def _exec_ops_expenses(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    args: OpsExpensesInput,
) -> ToolExecResult:
    from app.models.ops import DailyClosing

    cards: list[dict[str, Any]] = []
    b_date = _parse_date(args.business_date, anchor.hotel_today, anchor=anchor)

    if args.action == "daily_closing":
        hotel_id = tenant.require_hotel()
        backdated = await ops.backdated_payment_stats(db, hotel_id, b_date)
        existing_row = (
            await db.execute(
                select(DailyClosing).where(
                    DailyClosing.hotel_id == hotel_id, DailyClosing.business_date == b_date
                )
            )
        ).scalar_one_or_none()

        if existing_row is not None and existing_row.status == "closed":
            closing_data = {
                "business_date": existing_row.business_date,
                "status": existing_row.status,
                "checkins_count": existing_row.checkins_count,
                "checkouts_count": existing_row.checkouts_count,
                "current_guests_count": existing_row.current_guests_count,
                "occupancy_percent": existing_row.occupancy_percent,
                "cash_collected": existing_row.cash_collected,
                "upi_collected": existing_row.upi_collected,
                "total_revenue": existing_row.total_revenue,
                "total_expenses": existing_row.total_expenses,
                "refunds_total": existing_row.refunds_total,
                "dues_total": existing_row.dues_total,
                "cash_balance": existing_row.cash_balance,
                "backdated_payments": backdated,
            }
        elif b_date < anchor.hotel_today and existing_row is None:
            # Read-only historical snapshot — do not create stray open rows for past days
            snap = await ops._snapshot(db, hotel_id, b_date)
            closing_data = {
                "business_date": b_date,
                "status": "not_closed",
                "checkins_count": snap["checkins_count"],
                "checkouts_count": snap["checkouts_count"],
                "current_guests_count": snap["current_guests_count"],
                "occupancy_percent": snap["occupancy_percent"],
                "cash_collected": snap["cash_collected"],
                "upi_collected": snap["upi_collected"],
                "total_revenue": snap["total_revenue"],
                "total_expenses": snap["total_expenses"],
                "refunds_total": snap["refunds_total"],
                "dues_total": snap["dues_total"],
                "cash_balance": snap["cash_balance"],
                "backdated_payments": backdated,
            }
        else:
            closing = await ops.get_or_open_day(db, tenant, business_date=b_date)
            closing_data = {
                "business_date": closing.business_date,
                "status": closing.status,
                "checkins_count": closing.checkins_count,
                "checkouts_count": closing.checkouts_count,
                "current_guests_count": closing.current_guests_count,
                "occupancy_percent": closing.occupancy_percent,
                "cash_collected": closing.cash_collected,
                "upi_collected": closing.upi_collected,
                "total_revenue": closing.total_revenue,
                "total_expenses": closing.total_expenses,
                "refunds_total": closing.refunds_total,
                "dues_total": closing.dues_total,
                "cash_balance": closing.cash_balance,
                "backdated_payments": backdated,
            }

        cards.append(
            {
                "kind": "ops_snapshot",
                "title": f"Daily Closing ({b_date.isoformat()})",
                "data": {
                    "metrics": [
                        {"label": "Total Revenue", "value": f"Rs. {closing_data['total_revenue']}"},
                        {"label": "Cash Balance", "value": f"Rs. {closing_data['cash_balance']}"},
                        {
                            "label": "Paid Expenses",
                            "value": f"Rs. {closing_data['total_expenses']}",
                        },
                        {"label": "Pending Dues", "value": f"Rs. {closing_data['dues_total']}"},
                    ],
                    "deep_link": "/daily-closing",
                },
            }
        )
        return ToolExecResult(
            tool_name="ops_expenses_domain",
            domain_label="Daily Closing",
            cards=cards,
            suggestions=["Show today's expense breakdown", "Show shift handovers"],
            json_text=_dump(closing_data),
        )

    if args.action == "shift_handovers":
        handovers = await ops.list_handovers(db, tenant)
        if args.from_date or args.to_date:
            f_date, t_date = _date_window(
                args.from_date,
                args.to_date,
                anchor.prev_month_start,
                anchor.hotel_today,
                anchor,
            )
            handovers = [
                h for h in handovers if h.created_at and f_date <= h.created_at.date() <= t_date
            ]
        return ToolExecResult(
            tool_name="ops_expenses_domain",
            domain_label="Shift Handovers",
            json_text=_dump(
                {
                    "total": len(handovers),
                    "handovers": [
                        {
                            "created_at": h.created_at,
                            "opening_cash": h.opening_cash,
                            "closing_cash": h.closing_cash,
                            "payments_collected": h.payments_collected,
                            "confirmed": h.confirmed,
                            "notes": h.notes,
                        }
                        for h in handovers[:15]
                    ],
                }
            ),
        )

    if args.action == "list_expenses":
        f_date, t_date = _date_window(
            args.from_date, args.to_date, anchor.month_start, anchor.hotel_today, anchor
        )
        rows, total = await expenses.list_expenses(
            db,
            tenant,
            status=args.expense_status,
            from_date=f_date,
            to_date=t_date,
            limit=30,
            offset=0,
        )
        return ToolExecResult(
            tool_name="ops_expenses_domain",
            domain_label="Expense Entries",
            json_text=_dump(
                {
                    "from_date": f_date,
                    "to_date": t_date,
                    "total": total,
                    "expenses": [
                        {
                            "date": e.expense_date,
                            "amount": e.amount,
                            "payment_method": e.payment_method,
                            "status": e.status,
                            "description": e.description,
                        }
                        for e in rows[:25]
                    ],
                }
            ),
        )

    # expense_summary
    f_date, t_date = _date_window(
        args.from_date, args.to_date, anchor.month_start, anchor.hotel_today, anchor
    )
    summary = await expenses.expense_summary(db, tenant, from_date=f_date, to_date=t_date)
    exp_rep = await reports.expenses(db, tenant, f_date, t_date)
    merged = {
        **summary,
        "from_date": f_date,
        "to_date": t_date,
        "period_total": exp_rep.total,
        "by_status": exp_rep.by_status,
        "by_category": exp_rep.by_category,
    }
    return ToolExecResult(
        tool_name="ops_expenses_domain",
        domain_label="Expense Summary",
        suggestions=["Show today's daily closing", "Show list of expenses this month"],
        json_text=_dump(merged),
    )


async def _exec_workforce(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    args: WorkforceInput,
) -> ToolExecResult:
    if args.action == "attendance_history":
        f_date, t_date = _date_window(
            args.from_date,
            args.to_date,
            anchor.month_start,
            anchor.hotel_today,
            anchor,
        )
        rows, total = await attendance.history(
            db,
            tenant,
            from_date=f_date,
            to_date=t_date,
            q=args.query,
            limit=60,
            offset=0,
        )
        late_days = sum(1 for r in rows if (r.late_minutes or 0) > 0)
        early_days = sum(1 for r in rows if (r.early_out_minutes or 0) > 0)
        return ToolExecResult(
            tool_name="workforce_domain",
            domain_label="Staff Attendance History",
            suggestions=["Show attendance anomalies last month", "Show staff leaves"],
            json_text=_dump(
                {
                    "from_date": f_date,
                    "to_date": t_date,
                    "total_records": total,
                    "late_entries_in_sample": late_days,
                    "early_outs_in_sample": early_days,
                    "records": [r.model_dump() for r in rows[:30]],
                }
            ),
        )
    if args.action == "anomalies":
        f_date, t_date = _date_window(
            args.from_date,
            args.to_date,
            anchor.hotel_today - timedelta(days=7),
            anchor.hotel_today,
            anchor,
        )
        anom = await attendance.anomalies(db, tenant, from_date=f_date, to_date=t_date)
        return ToolExecResult(
            tool_name="workforce_domain",
            domain_label="Attendance Anomalies",
            json_text=_dump({"from_date": f_date, "to_date": t_date, **anom.model_dump()}),
        )
    if args.action == "leaves":
        leaves, total = await attendance.list_leaves(
            db,
            tenant,
            mine=False,
            limit=50 if (args.from_date or args.to_date) else 25,
            offset=0,
        )
        if args.from_date or args.to_date:
            f_date, t_date = _date_window(
                args.from_date,
                args.to_date,
                anchor.prev_month_start,
                anchor.hotel_today,
                anchor,
            )
            leaves = [
                lv for lv in leaves if lv.to_date >= f_date and lv.from_date <= t_date
            ]
            total = len(leaves)
        return ToolExecResult(
            tool_name="workforce_domain",
            domain_label="Staff Leaves",
            json_text=_dump({"total": total, "leaves": [lv.model_dump() for lv in leaves[:25]]}),
        )
    if args.action == "staff_directory":
        staff_list, total = await staff.list_staff(db, tenant, limit=50, offset=0)
        return ToolExecResult(
            tool_name="workforce_domain",
            domain_label="Staff Directory",
            json_text=_dump(
                {
                    "total_staff": total,
                    "staff": [
                        {
                            "full_name": s.full_name,
                            "staff_code": s.staff_code,
                            "role": s.role_code,
                            "department": s.department,
                            "status": s.status,
                            "phone": s.phone,
                            "shift_start": s.shift_start,
                            "shift_end": s.shift_end,
                        }
                        for s in staff_list[:30]
                    ],
                }
            ),
        )

    on_d = _parse_date(args.on_date, anchor.hotel_today, anchor=anchor)
    today_att = await attendance.today_attendance(db, tenant, on_date=on_d)
    return ToolExecResult(
        tool_name="workforce_domain",
        domain_label="Staff Attendance Today",
        suggestions=["Show pending staff leaves", "Show attendance history last month"],
        json_text=_dump(today_att.model_dump()),
    )


async def _exec_config_audit(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    args: ConfigAuditInput,
) -> ToolExecResult:
    hotel_id = tenant.require_hotel()
    if args.action == "subscription":
        sub = await subscriptions.get_active_subscription(db, hotel_id)
        plans = await subscriptions.list_plans(db)
        latest_req = await subscriptions.get_latest_renewal_request(db, hotel_id)
        current_plan_name: str | None = None
        if sub and sub.plan_id:
            try:
                cur_plan = await subscriptions.get_plan(db, sub.plan_id)
                current_plan_name = cur_plan.name
            except Exception:  # noqa: BLE001
                current_plan_name = None
        return ToolExecResult(
            tool_name="config_audit_domain",
            domain_label="Subscription & Available Plans",
            json_text=_dump(
                {
                    "current_subscription": {
                        "status": (
                            subscriptions.compute_sub_status(sub, anchor.hotel_today)
                            if sub
                            else "none"
                        ),
                        "raw_status": sub.status if sub else "none",
                        "plan_name": current_plan_name,
                        "start_date": sub.start_date if sub else None,
                        "expiry_date": sub.expiry_date if sub else None,
                        "grace_days": sub.grace_days if sub else None,
                    },
                    "latest_renewal_request": (
                        {
                            "status": latest_req.status,
                            "payment_mode": latest_req.payment_mode,
                            "created_at": latest_req.created_at,
                        }
                        if latest_req
                        else None
                    ),
                    "available_plans": [
                        {
                            "code": p.code,
                            "name": p.name,
                            "duration_days": p.duration_days,
                            "price": p.price,
                            "mrp_price": p.mrp_price,
                            "description": p.description,
                        }
                        for p in plans
                    ],
                }
            ),
        )
    if args.action == "notifications":
        n_from: date | None = None
        n_to: date | None = None
        if args.from_date or args.to_date:
            n_from, n_to = _date_window(
                args.from_date,
                args.to_date,
                anchor.prev_month_start,
                anchor.hotel_today,
                anchor,
            )
        notif_out = await notifications.list_notifications(
            db,
            tenant,
            unread_only=False,
            from_date=n_from,
            to_date=n_to,
            limit=30 if (n_from or n_to) else 20,
            offset=0,
        )
        return ToolExecResult(
            tool_name="config_audit_domain",
            domain_label="Hotel Notifications",
            json_text=_dump(
                {
                    "unread_count": notif_out.unread,
                    "total": notif_out.total,
                    "recent": [
                        {
                            "title": n.title,
                            "body": n.body,
                            "category": n.category,
                            "created_at": n.created_at,
                        }
                        for n in notif_out.items[:20]
                    ],
                }
            ),
        )
    if args.action == "audit_logs":
        from app.models.platform import AuditLog

        stmt = select(AuditLog).where(AuditLog.hotel_id == hotel_id)
        if args.from_date or args.to_date:
            f_date, t_date = _date_window(
                args.from_date,
                args.to_date,
                anchor.prev_month_start,
                anchor.hotel_today,
                anchor,
            )
            stmt = stmt.where(
                func.date(AuditLog.created_at) >= f_date,
                func.date(AuditLog.created_at) <= t_date,
            )
        rows = list(
            (await db.execute(stmt.order_by(AuditLog.created_at.desc()).limit(35)))
            .scalars()
            .all()
        )
        return ToolExecResult(
            tool_name="config_audit_domain",
            domain_label="Audit Logs",
            json_text=_dump(
                {
                    "logs": [
                        {
                            "action": r.action,
                            "entity_type": r.entity_type,
                            "created_at": r.created_at,
                            "after": r.after,
                        }
                        for r in rows
                    ]
                }
            ),
        )

    hotel = await get_hotel(db, hotel_id)
    settings = await get_or_create_settings(db, hotel_id)
    _, is_reg, inclusive = await get_gst_context(db, hotel_id)
    smart = await reports.smart_dashboard(db, tenant)
    overview_payload: dict[str, Any] = {
        "hotel_name": hotel.name,
        "city": hotel.city,
        "timezone": hotel.timezone,
        "access_mode": settings.access_mode,
        "check_in_time": settings.check_in_time,
        "check_out_time": settings.check_out_time,
        "early_checkin_grace_minutes": settings.early_checkin_grace_minutes,
        "late_checkout_grace_minutes": settings.late_checkout_grace_minutes,
        "early_checkin_fee_per_hour": settings.early_checkin_fee_per_hour,
        "late_checkout_fee_per_hour": settings.late_checkout_fee_per_hour,
        "gst_mode": gst_mode(is_reg, inclusive),
        "kpis_30d": smart.kpis.model_dump(),
        "insights": [i.model_dump() for i in smart.insights[:5]],
    }
    if args.from_date or args.to_date:
        f_date, t_date = _date_window(
            args.from_date, args.to_date, anchor.prev_month_start, anchor.hotel_today, anchor
        )
        p_rev = await reports.revenue(db, tenant, f_date, t_date)
        p_occ = await reports.occupancy(db, tenant, f_date, t_date)
        p_exp = await reports.expenses(db, tenant, f_date, t_date)
        overview_payload["requested_period"] = {
            "from_date": f_date,
            "to_date": t_date,
            "revenue": p_rev.model_dump(),
            "occupancy": p_occ.model_dump(),
            "expenses": p_exp.model_dump(),
        }
    return ToolExecResult(
        tool_name="config_audit_domain",
        domain_label="Hotel Overview & KPIs",
        json_text=_dump(overview_payload),
    )


# ── OpenAI/Groq Tool Registry (Pruned by Permission + access_mode) ───────────


def _strip_schema_titles(node: Any) -> Any:
    """Recursively strip verbose Pydantic `title` keys to reduce LLM tool token burn."""
    if isinstance(node, dict):
        return {
            k: _strip_schema_titles(v)
            for k, v in node.items()
            if k != "title"
        }
    if isinstance(node, list):
        return [_strip_schema_titles(item) for item in node]
    return node


def build_allowed_tools(tenant: TenantContext) -> list[dict[str, Any]]:
    """Build Groq/OpenAI tool specs filtered by tenant permissions & access_mode."""
    tools: list[dict[str, Any]] = []

    if tenant.can(Permission.ROOMS_VIEW):
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": "rooms_hk_domain",
                    "description": (
                        "Read live room inventory, room buckets "
                        "(available/occupied/reserved/cleaning/maintenance), "
                        "time-aware availability for dates, room types/tariffs, "
                        "housekeeping tasks (supports from_date/to_date), maintenance, "
                        "and historical/current room utilization (from_date/to_date)."
                    ),
                    "parameters": _strip_schema_titles(RoomsHkInput.model_json_schema()),
                },
            }
        )

    if tenant.can(Permission.BOOKINGS_VIEW) or tenant.can(Permission.GUESTS_VIEW):
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": "bookings_stay_domain",
                    "description": (
                        "Read current in-house guests (with live balance dues), "
                        "historical or upcoming bookings by status/search query/date range "
                        "(from_date/to_date), arrivals/check-ins for today or any past/future "
                        "target_date (YYYY-MM-DD), overdue checkouts, missed arrivals, "
                        "and guest directory lookup."
                    ),
                    "parameters": _strip_schema_titles(BookingsStayInput.model_json_schema()),
                },
            }
        )

    if tenant.can(Permission.PAYMENTS_VIEW) or tenant.can(Permission.FINANCIAL_REPORTS):
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": "finance_gst_domain",
                    "description": (
                        "Read exact checkout settlement quote for a booking or room, "
                        "historical or current revenue & occupancy reports, payment summaries "
                        "(Cash/UPI/Card), billing history, tax invoices, GST summaries, "
                        "and restaurant/food billing for any from_date/to_date window."
                    ),
                    "parameters": _strip_schema_titles(FinanceGstInput.model_json_schema()),
                },
            }
        )

    if tenant.access_mode in ("checkin_expense", "full") and (
        tenant.can(Permission.DAILY_CLOSING) or tenant.can(Permission.EXPENSES_VIEW)
    ):
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": "ops_expenses_domain",
                    "description": (
                        "Read current or historical daily closing snapshot (business_date: "
                        "cash balance, revenue, refunds, dues), shift handovers, and "
                        "expense summaries/entries with category breakdown for any dates."
                    ),
                    "parameters": _strip_schema_titles(OpsExpensesInput.model_json_schema()),
                },
            }
        )

    if tenant.access_mode == "full" and tenant.can(Permission.STAFF_ATTENDANCE_VIEW):
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": "workforce_domain",
                    "description": (
                        "Read daily attendance (on_date), multi-day attendance_history and "
                        "anomalies for any historical from_date/to_date range (including previous "
                        "months), staff leave requests, and full staff directory/roles/shifts."
                    ),
                    "parameters": _strip_schema_titles(WorkforceInput.model_json_schema()),
                },
            }
        )

    if tenant.can(Permission.HOTEL_VIEW):
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": "config_audit_domain",
                    "description": (
                        "Read hotel overview, 30-day or historical from_date/to_date KPIs "
                        "(revenue, occupancy, expenses), check-in/out policies, grace fees, "
                        "GST mode, current subscription status & plans, hotel notifications, "
                        "and audit activity logs (supports from_date/to_date)."
                    ),
                    "parameters": _strip_schema_titles(ConfigAuditInput.model_json_schema()),
                },
            }
        )

    return tools


async def dispatch_domain_tool(
    db: AsyncSession,
    tenant: TenantContext,
    anchor: TemporalAnchor,
    name: str,
    raw_args: str,
) -> ToolExecResult:
    """Validate Groq JSON args and invoke the corresponding read-only domain module."""
    try:
        parsed = json.loads(raw_args) if raw_args.strip() else {}
    except json.JSONDecodeError as exc:
        return ToolExecResult(
            tool_name=name,
            domain_label=name,
            json_text=_dump({"error": f"Invalid JSON arguments: {exc}"}),
        )

    try:
        if name == "rooms_hk_domain" and tenant.can(Permission.ROOMS_VIEW):
            return await _exec_rooms_hk(db, tenant, anchor, RoomsHkInput.model_validate(parsed))
        if name == "bookings_stay_domain" and (
            tenant.can(Permission.BOOKINGS_VIEW) or tenant.can(Permission.GUESTS_VIEW)
        ):
            return await _exec_bookings_stay(
                db, tenant, anchor, BookingsStayInput.model_validate(parsed)
            )
        if name == "finance_gst_domain" and (
            tenant.can(Permission.PAYMENTS_VIEW) or tenant.can(Permission.FINANCIAL_REPORTS)
        ):
            return await _exec_finance_gst(
                db, tenant, anchor, FinanceGstInput.model_validate(parsed)
            )
        if (
            name == "ops_expenses_domain"
            and tenant.access_mode in ("checkin_expense", "full")
            and (tenant.can(Permission.DAILY_CLOSING) or tenant.can(Permission.EXPENSES_VIEW))
        ):
            return await _exec_ops_expenses(
                db, tenant, anchor, OpsExpensesInput.model_validate(parsed)
            )
        if (
            name == "workforce_domain"
            and tenant.access_mode == "full"
            and tenant.can(Permission.STAFF_ATTENDANCE_VIEW)
        ):
            return await _exec_workforce(
                db, tenant, anchor, WorkforceInput.model_validate(parsed)
            )
        if name == "config_audit_domain" and tenant.can(Permission.HOTEL_VIEW):
            return await _exec_config_audit(
                db, tenant, anchor, ConfigAuditInput.model_validate(parsed)
            )
    except Exception as exc:  # noqa: BLE001
        return ToolExecResult(
            tool_name=name,
            domain_label=name,
            json_text=_dump({"error": str(exc)}),
        )

    return ToolExecResult(
        tool_name=name,
        domain_label=name,
        json_text=_dump({"error": "Tool not permitted for your role or hotel access mode."}),
    )
