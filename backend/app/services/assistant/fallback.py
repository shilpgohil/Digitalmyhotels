"""Deterministic fallback intent routing and English summary formatting.

Used when Groq synthesis hits rate limits or payload errors after read-only
hotel database tools have already returned live records, or to avoid wasteful
second tool-selection rounds on single-domain operational queries.
"""

from __future__ import annotations

import json
import re
from calendar import monthrange
from datetime import date, timedelta
from typing import Any

from app.core.permissions import Permission
from app.core.tenant import TenantContext
from app.services.assistant.domain_agents import ToolExecResult
from app.services.assistant.temporal import TemporalAnchor

# Maps user intent patterns cleanly to domain tool + action
_INTENT_RULES: list[tuple[re.Pattern[str], str, dict[str, Any], Permission]] = [
    (
        re.compile(r"\b(daily\s*closing|cash\s*balance|closing\s*balance)\b", re.I),
        "ops_expenses_domain",
        {"action": "daily_closing"},
        Permission.DAILY_CLOSING,
    ),
    (
        re.compile(r"\b(shift\s*handover|handovers)\b", re.I),
        "ops_expenses_domain",
        {"action": "shift_handovers"},
        Permission.DAILY_CLOSING,
    ),
    (
        re.compile(r"\b(expense|expenses|spending)\b", re.I),
        "ops_expenses_domain",
        {"action": "expense_summary"},
        Permission.EXPENSES_VIEW,
    ),
    (
        re.compile(r"\b(available\s*rooms?|vacant|tonight|availability)\b", re.I),
        "rooms_hk_domain",
        {"action": "availability"},
        Permission.ROOMS_VIEW,
    ),
    (
        re.compile(r"\b(housekeeping|cleaning\s*queue|rooms?\s*needing\s*cleaning|dirty)\b", re.I),
        "rooms_hk_domain",
        {"action": "housekeeping"},
        Permission.ROOMS_VIEW,
    ),
    (
        re.compile(r"\b(maintenance|repair|out\s*of\s*service)\b", re.I),
        "rooms_hk_domain",
        {"action": "maintenance"},
        Permission.ROOMS_VIEW,
    ),
    (
        re.compile(r"\b(room\s*status|all\s*rooms|room\s*floor)\b", re.I),
        "rooms_hk_domain",
        {"action": "rooms_overview"},
        Permission.ROOMS_VIEW,
    ),
    (
        re.compile(r"\b(in[-\s]*house|current\s*guests?|pending\s*dues?|balance\s*dues?)\b", re.I),
        "bookings_stay_domain",
        {"action": "current_guests"},
        Permission.GUESTS_VIEW,
    ),
    (
        re.compile(r"\b(arrivals?|arriving\s*today|expected\s*arrivals?)\b", re.I),
        "bookings_stay_domain",
        {"action": "arrivals_today"},
        Permission.BOOKINGS_VIEW,
    ),
    (
        re.compile(r"\b(overdue|missed\s*arrivals?|no[-\s]*show)\b", re.I),
        "bookings_stay_domain",
        {"action": "overdue_and_missed"},
        Permission.BOOKINGS_VIEW,
    ),
    (
        re.compile(r"\b(bookings?|reservations?|check[-\s]?outs?|checked\s*out)\b", re.I),
        "bookings_stay_domain",
        {"action": "list_bookings"},
        Permission.BOOKINGS_VIEW,
    ),
    (
        re.compile(r"\b(invoices?|bills?|tax\s*invoices?)\b", re.I),
        "finance_gst_domain",
        {"action": "invoices"},
        Permission.PAYMENTS_VIEW,
    ),
    (
        re.compile(r"\b(payment\s*summary|collections?|upi|cash\s*vs)\b", re.I),
        "finance_gst_domain",
        {"action": "payment_summary"},
        Permission.PAYMENTS_VIEW,
    ),
    (
        re.compile(r"\b(revenue|occupancy\s*report)\b", re.I),
        "finance_gst_domain",
        {"action": "revenue_report"},
        Permission.FINANCIAL_REPORTS,
    ),
    (
        re.compile(r"\b(gst|cgst|sgst|igst|tax\s*summary)\b", re.I),
        "finance_gst_domain",
        {"action": "gst_summary"},
        Permission.FINANCIAL_REPORTS,
    ),
    (
        re.compile(r"\b(attendance|staff\s*today|present|late\s*staff)\b", re.I),
        "workforce_domain",
        {"action": "today_attendance"},
        Permission.STAFF_ATTENDANCE_VIEW,
    ),
    (
        re.compile(r"\b(leave\s*requests?|staff\s*leaves?)\b", re.I),
        "workforce_domain",
        {"action": "leaves"},
        Permission.STAFF_ATTENDANCE_VIEW,
    ),
    (
        re.compile(r"\b(subscription|plan|plans|pricing|renewal|upgrade)\b", re.I),
        "config_audit_domain",
        {"action": "subscription"},
        Permission.HOTEL_VIEW,
    ),
    (
        re.compile(r"\b(notifications?|alerts?)\b", re.I),
        "config_audit_domain",
        {"action": "notifications"},
        Permission.HOTEL_VIEW,
    ),
    (
        re.compile(r"\b(audit\s*logs?|activity\s*logs?)\b", re.I),
        "config_audit_domain",
        {"action": "audit_logs"},
        Permission.HOTEL_VIEW,
    ),
]

_DOMAIN_GROUPS: list[tuple[str, re.Pattern[str]]] = [
    (
        "rooms",
        re.compile(
            r"\b(room|rooms|vacant|availab\w*|clean\w*|housekeep\w*|maint\w*|tariff)\b",
            re.I,
        ),
    ),
    (
        "bookings",
        re.compile(
            r"\b(guest|guests|arrival\w*|check[\s-]?in|check[\s-]?out|overdue|booking\w*|reserv\w*|missed)\b",
            re.I,
        ),
    ),
    (
        "finance",
        re.compile(
            r"\b(payment\w*|revenue|gst|tax|invoice\w*|restaurant|quote|collection\w*|billing)\b",
            re.I,
        ),
    ),
    ("expenses", re.compile(r"\b(expense\w*|handover\w*|daily\s*closing)\b", re.I)),
    ("staff", re.compile(r"\b(staff|attend\w*|late|early|absent|leave\w*|employee\w*)\b", re.I)),
    (
        "config",
        re.compile(
            r"\b(plan\w*|subscri\w*|renew\w*|upgrade|audit|notif\w*|policy|policies|kpi\w*)\b",
            re.I,
        ),
    ),
]


_MONTH_MAP = {
    "january": 1,
    "jan": 1,
    "february": 2,
    "feb": 2,
    "march": 3,
    "mar": 3,
    "april": 4,
    "apr": 4,
    "may": 5,
    "june": 6,
    "jun": 6,
    "july": 7,
    "jul": 7,
    "august": 8,
    "aug": 8,
    "september": 9,
    "sep": 9,
    "sept": 9,
    "october": 10,
    "oct": 10,
    "november": 11,
    "nov": 11,
    "december": 12,
    "dec": 12,
}

_ISO_DATE_RE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")
_DMY_DATE_RE = re.compile(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b")
_MONTH_YEAR_RE = re.compile(
    r"\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
    r"(?:\s+(\d{4}))?\b",
    re.I,
)


def _extract_fallback_dates(
    text: str, anchor: TemporalAnchor | None
) -> tuple[date, date] | None:
    if anchor is None:
        return None
    low = text.lower()
    if re.search(r"\b(last|previous|prev)\s+month\b", low):
        return anchor.prev_month_start, anchor.prev_month_end
    if re.search(r"\bthis\s+month\b", low):
        return anchor.month_start, anchor.hotel_today
    if re.search(r"\byesterday\b", low):
        return anchor.hotel_yesterday, anchor.hotel_yesterday
    if re.search(r"\blast\s+7\s+days\b|\bthis\s+week\b|\bpast\s+week\b", low):
        return anchor.hotel_today - timedelta(days=6), anchor.hotel_today
    if re.search(r"\blast\s+30\s+days\b|\bpast\s+30\s+days\b", low):
        return anchor.hotel_today - timedelta(days=29), anchor.hotel_today

    iso_matches = _ISO_DATE_RE.findall(text)
    if len(iso_matches) >= 2:
        try:
            d1 = date.fromisoformat(iso_matches[0])
            d2 = date.fromisoformat(iso_matches[1])
            return (d1, d2) if d2 >= d1 else (d2, d1)
        except ValueError:
            pass
    elif len(iso_matches) == 1:
        try:
            d1 = date.fromisoformat(iso_matches[0])
            return d1, d1
        except ValueError:
            pass

    dmy_matches = _DMY_DATE_RE.findall(text)
    if dmy_matches:
        parsed_dmy: list[date] = []
        for dd, mm, yyyy in dmy_matches[:2]:
            try:
                parsed_dmy.append(date(int(yyyy), int(mm), int(dd)))
            except ValueError:
                continue
        if len(parsed_dmy) >= 2:
            d1, d2 = parsed_dmy[0], parsed_dmy[1]
            return (d1, d2) if d2 >= d1 else (d2, d1)
        if len(parsed_dmy) == 1:
            return parsed_dmy[0], parsed_dmy[0]

    m_match = _MONTH_YEAR_RE.search(low)
    if m_match:
        m_num = _MONTH_MAP.get(m_match.group(1).lower())
        if m_num:
            yr = int(m_match.group(2)) if m_match.group(2) else anchor.hotel_today.year
            if not m_match.group(2) and m_num > anchor.hotel_today.month:
                yr -= 1
            return date(yr, m_num, 1), date(yr, m_num, monthrange(yr, m_num)[1])
    return None


def infer_fallback_tool(
    message: str,
    tenant: TenantContext,
    *,
    anchor: TemporalAnchor | None = None,
) -> tuple[str, dict[str, Any]] | None:
    """Match unambiguous operational intents so core queries survive Groq outages."""
    text = (message or "").strip()
    if not text:
        return None
    date_window = _extract_fallback_dates(text, anchor)

    for pattern, tool_name, base_args, perm in _INTENT_RULES:
        if not tenant.can(perm):
            continue
        if tool_name == "ops_expenses_domain" and tenant.access_mode not in (
            "checkin_expense",
            "full",
        ):
            continue
        if tool_name == "workforce_domain" and tenant.access_mode != "full":
            continue
        if pattern.search(text):
            args = dict(base_args)
            if date_window is not None:
                f_d, t_d = date_window
                if tool_name == "ops_expenses_domain":
                    if args.get("action") == "daily_closing" and f_d == t_d:
                        args["business_date"] = f_d.isoformat()
                    else:
                        args["from_date"] = f_d.isoformat()
                        args["to_date"] = t_d.isoformat()
                        if args.get("action") == "daily_closing":
                            # Multi-day closing query maps cleanly to revenue/expense window
                            args["business_date"] = t_d.isoformat()
                elif tool_name == "finance_gst_domain":
                    args["from_date"] = f_d.isoformat()
                    args["to_date"] = t_d.isoformat()
                elif tool_name == "workforce_domain":
                    if args.get("action") == "today_attendance" and f_d != t_d:
                        args["action"] = "attendance_history"
                        args["from_date"] = f_d.isoformat()
                        args["to_date"] = t_d.isoformat()
                    elif args.get("action") == "today_attendance":
                        args["on_date"] = f_d.isoformat()
                    else:
                        args["from_date"] = f_d.isoformat()
                        args["to_date"] = t_d.isoformat()
                elif tool_name == "bookings_stay_domain":
                    if args.get("action") == "arrivals_today" and f_d == t_d:
                        args["target_date"] = f_d.isoformat()
                    elif args.get("action") in ("list_bookings", "current_guests"):
                        args["action"] = "list_bookings"
                        args["from_date"] = f_d.isoformat()
                        args["to_date"] = t_d.isoformat()
                elif tool_name in ("rooms_hk_domain", "config_audit_domain"):
                    args["from_date"] = f_d.isoformat()
                    args["to_date"] = t_d.isoformat()
            return tool_name, args
    return None


def needs_followup_round(
    user_message: str, round_results: list[ToolExecResult]
) -> bool:
    """Decide whether Round 1 tool-selection is genuinely needed after Round 0.

    Skips redundant 2nd full-tool-schema LLM calls for self-contained single-domain
    queries (saving ~40-50% Groq TPM per turn), while keeping multi-round
    chaining whenever an error needs recovery or multiple distinct domains exist.
    """
    if not round_results:
        return True
    for res in round_results:
        try:
            payload = json.loads(res.json_text)
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict) and payload.get("error"):
            return True

    if len(round_results) >= 2:
        return False

    matched_groups = {
        name for name, pat in _DOMAIN_GROUPS if pat.search(user_message or "")
    }
    return len(matched_groups) > 1


def _fmt_rs(val: Any) -> str:
    if val is None or val == "":
        return "Rs. 0"
    s = str(val).strip()
    if s.startswith("Rs.") or s.startswith("₹"):
        return s
    return f"Rs. {s}"


def format_tool_fallback_summary(
    executed_tools: list[tuple[str, ToolExecResult]],
    cards: list[dict[str, Any]],
) -> str:
    """Build a crisp, strictly DB-grounded English answer from executed tools/cards."""
    sections: list[str] = []

    for _tool_name, res in executed_tools:
        try:
            data = json.loads(res.json_text)
        except json.JSONDecodeError:
            data = {}
        if not isinstance(data, dict):
            continue

        label = res.domain_label or "Hotel Summary"
        lines: list[str] = [f"**{label}**"]

        if "business_date" in data and "cash_balance" in data:
            status_val = data.get("status", "open")
            lines.append(
                f"- Business date: {data.get('business_date')} (status: {status_val})"
            )
            lines.append(f"- Total revenue: {_fmt_rs(data.get('total_revenue'))}")
            lines.append(
                f"- Collections: Cash {_fmt_rs(data.get('cash_collected'))} | "
                f"UPI {_fmt_rs(data.get('upi_collected'))}"
            )
            lines.append(f"- Cash balance: {_fmt_rs(data.get('cash_balance'))}")
            lines.append(f"- Paid expenses: {_fmt_rs(data.get('total_expenses'))}")
            lines.append(f"- Refunds total: {_fmt_rs(data.get('refunds_total'))}")
            lines.append(f"- Pending dues: {_fmt_rs(data.get('dues_total'))}")
            lines.append(
                f"- Operations: {data.get('checkins_count', 0)} check-ins, "
                f"{data.get('checkouts_count', 0)} check-outs, "
                f"{data.get('current_guests_count', 0)} in-house guests"
            )
            sections.append("\n".join(lines))
            continue

        if "ready_available_count" in data:
            lines.append(
                f"- Ready available rooms ({data.get('check_in')} to {data.get('check_out')}): "
                f"{data.get('ready_available_count', 0)}"
            )
            lines.append(f"- Cleaning queue: {data.get('cleaning_queue_count', 0)} room(s)")
            avail_list = data.get("available_rooms") or []
            if isinstance(avail_list, list) and avail_list:
                room_nums = ", ".join(
                    str(r.get("room_number")) for r in avail_list[:10] if isinstance(r, dict)
                )
                if room_nums:
                    lines.append(f"- Available room numbers: {room_nums}")
            clean_list = data.get("cleaning_rooms") or []
            if isinstance(clean_list, list) and clean_list:
                clean_nums = ", ".join(
                    str(r.get("room_number")) for r in clean_list[:10] if isinstance(r, dict)
                )
                if clean_nums:
                    lines.append(f"- Pending cleaning: {clean_nums}")
            sections.append("\n".join(lines))
            continue

        if "total_collected" in data:
            lines.append(f"- Total collected: {_fmt_rs(data.get('total_collected'))}")
            lines.append(
                f"- Cash: {_fmt_rs(data.get('cash'))} | UPI: {_fmt_rs(data.get('upi'))} | "
                f"Card: {_fmt_rs(data.get('card'))}"
            )
            lines.append(f"- Refunds: {_fmt_rs(data.get('refunds'))}")
            sections.append("\n".join(lines))
            continue

        if (
            ("total_amount" in data and "approved_amount" in data)
            or ("paid_amount" in data and "count" in data and "expenses" not in data)
        ):
            if data.get("from_date") and data.get("to_date"):
                lines.append(f"- Period: {data['from_date']} to {data['to_date']}")
            if "period_total" in data:
                lines.append(f"- Period expenses total: {_fmt_rs(data['period_total'])}")
            for k in ("total_amount", "approved_amount", "paid_amount", "pending_amount", "count"):
                if k in data:
                    title_k = k.replace("_", " ").capitalize()
                    val = data[k] if k == "count" else _fmt_rs(data[k])
                    lines.append(f"- {title_k}: {val}")
            by_cat = data.get("by_category") or {}
            if isinstance(by_cat, dict) and by_cat:
                cat_parts = [f"{ck}: {_fmt_rs(cv)}" for ck, cv in list(by_cat.items())[:8]]
                lines.append(f"- Categories: {', '.join(cat_parts)}")
            sections.append("\n".join(lines))
            continue

        if "total_records" in data and "records" in data:
            lines.append(
                f"- Period: {data.get('from_date')} to {data.get('to_date')} "
                f"({data.get('total_records', 0)} attendance record(s))"
            )
            lines.append(
                f"- Late entries: {data.get('late_entries_in_sample', 0)} | "
                f"Early outs: {data.get('early_outs_in_sample', 0)}"
            )
            sections.append("\n".join(lines))
            continue

        if "total_in_house" in data:
            lines.append(f"- In-house guests: {data.get('total_in_house', 0)}")
            guest_rows = data.get("guests") or []
            for g in guest_rows[:8]:
                if isinstance(g, dict):
                    rooms_txt = ", ".join(g.get("rooms") or [])
                    lines.append(
                        f"- {g.get('primary_guest_name') or 'Guest'} "
                        f"(Room {rooms_txt or '—'}, {g.get('booking_number', '')}): "
                        f"due {_fmt_rs(g.get('due_amount'))}"
                    )
            sections.append("\n".join(lines))
            continue

        # Generic compact summary of scalar & list fields
        scalar_count = 0
        for k, v in data.items():
            if scalar_count >= 8:
                break
            if isinstance(v, str | int | float | bool) and v is not None:
                lines.append(f"- {k.replace('_', ' ').capitalize()}: {v}")
                scalar_count += 1
            elif isinstance(v, list):
                lines.append(f"- {k.replace('_', ' ').capitalize()}: {len(v)} record(s)")
                scalar_count += 1
        sections.append("\n".join(lines))

    if sections:
        return "\n\n".join(sections)

    # Last-resort summary built directly from emitted cards
    card_lines: list[str] = ["**Live Hotel Summary**"]
    for card in cards[:4]:
        title = card.get("title") or "Snapshot"
        card_lines.append(f"- {title}")
        cdata = card.get("data") or {}
        for m in cdata.get("metrics") or []:
            if isinstance(m, dict) and m.get("label"):
                card_lines.append(f"  - {m['label']}: {m.get('value', '—')}")
        for item in (cdata.get("items") or [])[:5]:
            if isinstance(item, dict):
                label_parts = [
                    str(item[k])
                    for k in ("room_number", "guest_name", "booking_number", "due_amount", "status")
                    if item.get(k) not in (None, "")
                ]
                if label_parts:
                    card_lines.append(f"  - {' · '.join(label_parts)}")
    return "\n".join(card_lines)
