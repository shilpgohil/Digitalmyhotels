"""Live temporal anchor for hotel-local reasoning (prevents stale cutoff answers)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


@dataclass(frozen=True)
class TemporalAnchor:
    utc_iso: str
    hotel_timezone: str
    hotel_now_human: str
    hotel_today: date
    hotel_yesterday: date
    hotel_tomorrow: date
    month_start: date
    prev_month_start: date
    prev_month_end: date
    indian_fy: str

    def to_prompt_block(self) -> str:
        prev_label = self.prev_month_start.strftime("%B %Y")
        return (
            "AUTHORITATIVE REAL-TIME CLOCK (NEVER IGNORE):\n"
            f"- Current UTC: {self.utc_iso}\n"
            f"- Hotel Timezone: {self.hotel_timezone}\n"
            f"- Hotel Local Date & Time: {self.hotel_now_human}\n"
            f"- Today: {self.hotel_today.isoformat()} | "
            f"Yesterday: {self.hotel_yesterday.isoformat()} | "
            f"Tomorrow: {self.hotel_tomorrow.isoformat()}\n"
            f"- This Month Start: {self.month_start.isoformat()} | "
            f"Previous Month ({prev_label}): "
            f"{self.prev_month_start.isoformat()} to {self.prev_month_end.isoformat()}\n"
            f"- Indian Financial Year: {self.indian_fy}\n"
            "Resolve all relative dates ('today', 'yesterday', 'tomorrow', 'this week', "
            "'this month', 'last month', 'previous month') strictly from Today above. "
            "Never say your knowledge ends in 2023/2024 or claim you do not know the current date. "
            "HISTORICAL DATA RULE: All historical hotel records (previous months, past dates, "
            "past invoices, bookings, attendance, daily closings, expenses) ARE stored and "
            "accessible in the database via tool parameters (`from_date`, `to_date`, "
            "`business_date`, `on_date`, `target_date`). NEVER say you lack access to previous "
            "months or historical dates — always call the relevant tool with the exact YYYY-MM-DD "
            "dates first."
        )


def _safe_tz(tz_name: str | None) -> tuple[str, ZoneInfo]:
    candidate = (tz_name or "Asia/Kolkata").strip() or "Asia/Kolkata"
    try:
        return candidate, ZoneInfo(candidate)
    except ZoneInfoNotFoundError:
        return "Asia/Kolkata", ZoneInfo("Asia/Kolkata")


def build_temporal_anchor(
    tz_name: str | None, *, now_utc: datetime | None = None
) -> TemporalAnchor:
    utc_now = now_utc or datetime.now(UTC)
    if utc_now.tzinfo is None:
        utc_now = utc_now.replace(tzinfo=UTC)
    tz_label, zone = _safe_tz(tz_name)
    local_now = utc_now.astimezone(zone)
    today = local_now.date()
    month_start = today.replace(day=1)
    prev_month_end = month_start - timedelta(days=1)
    prev_month_start = prev_month_end.replace(day=1)
    fy_start = today.year if today.month >= 4 else today.year - 1
    indian_fy = f"FY {fy_start}-{str(fy_start + 1)[-2:]}"
    return TemporalAnchor(
        utc_iso=utc_now.isoformat(timespec="seconds"),
        hotel_timezone=tz_label,
        hotel_now_human=local_now.strftime("%A, %d %b %Y, %H:%M %Z"),
        hotel_today=today,
        hotel_yesterday=today - timedelta(days=1),
        hotel_tomorrow=today + timedelta(days=1),
        month_start=month_start,
        prev_month_start=prev_month_start,
        prev_month_end=prev_month_end,
        indian_fy=indian_fy,
    )
