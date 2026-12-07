from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from app.core.permissions import Permission, RoleCode, has_permission
from app.core.tenant import TenantContext
from app.services.assistant.domain_agents import build_allowed_tools, dispatch_domain_tool
from app.services.assistant.groq_client import GroqClient
from app.services.assistant.memory import (
    build_thread_title,
    compact_history_messages,
    extract_entities,
    merge_entity_memory,
)
from app.services.assistant.orchestrator import _build_plain_stream_messages, _build_system_prompt
from app.services.assistant.temporal import build_temporal_anchor


def _owner_tenant(access_mode: str = "full") -> TenantContext:
    return TenantContext(
        user_id=uuid4(),
        hotel_id=uuid4(),
        role=RoleCode.OWNER,
        is_super_admin=False,
        access_mode=access_mode,
    )


class TestAssistantPermissions:
    def test_only_hotel_owner_has_assistant_use_among_partner_roles(self) -> None:
        assert has_permission(RoleCode.OWNER, Permission.ASSISTANT_USE)
        for denied_role in (
            RoleCode.MANAGER,
            RoleCode.ADMIN,
            RoleCode.RECEPTIONIST,
            RoleCode.HOUSEKEEPING,
            RoleCode.GENERAL_STAFF,
        ):
            assert not has_permission(denied_role, Permission.ASSISTANT_USE), denied_role

    def test_tool_pruning_by_access_mode(self) -> None:
        full_names = {
            t["function"]["name"] for t in build_allowed_tools(_owner_tenant("full"))
        }
        assert full_names == {
            "rooms_hk_domain",
            "bookings_stay_domain",
            "finance_gst_domain",
            "ops_expenses_domain",
            "workforce_domain",
            "config_audit_domain",
        }

        exp_names = {
            t["function"]["name"] for t in build_allowed_tools(_owner_tenant("checkin_expense"))
        }
        assert "workforce_domain" not in exp_names
        assert "ops_expenses_domain" in exp_names

        basic_names = {
            t["function"]["name"] for t in build_allowed_tools(_owner_tenant("checkin_only"))
        }
        assert "workforce_domain" not in basic_names
        assert "ops_expenses_domain" not in basic_names
        assert {"rooms_hk_domain", "bookings_stay_domain", "finance_gst_domain", "config_audit_domain"} <= basic_names


class TestTemporalAndPrompt:
    def test_temporal_anchor_ist_and_invalid_tz_fallback(self) -> None:
        fixed = datetime(2026, 12, 3, 10, 30, 0, tzinfo=UTC)
        anchor = build_temporal_anchor("Asia/Kolkata", now_utc=fixed)
        assert anchor.hotel_timezone == "Asia/Kolkata"
        assert anchor.hotel_today.isoformat() == "2026-12-03"
        assert anchor.indian_fy == "FY 2026-27"
        block = anchor.to_prompt_block()
        assert "2026-12-03" in block
        assert "2023/2024" in block

        fallback = build_temporal_anchor("Invalid/Zone", now_utc=fixed)
        assert fallback.hotel_timezone == "Asia/Kolkata"

    def test_system_prompt_enforces_english_only_and_readonly(self) -> None:
        anchor = build_temporal_anchor("Asia/Kolkata")
        prompt = _build_system_prompt(
            hotel_name="Meridian Court",
            access_mode="full",
            anchor=anchor,
            entity_memory={"bookings": ["BK-1048"], "rooms": ["204"]},
            page_context={"route": "/checkout"},
        )
        assert "Hindi (Devanagari), or Hinglish" in prompt
        assert "ENGLISH ONLY" in prompt
        assert "strictly READ-ONLY" in prompt
        assert "BK-1048" in prompt


class TestMemoryAndDispatchGuards:
    def test_title_and_entity_extraction_and_merge(self) -> None:
        assert build_thread_title("Aaj room 204 ka checkout balance dikhao") == "Aaj room 204 ka checkout balance dikhao"
        assert build_thread_title("आज के सभी चेक-इन दिखाओ") == "Hotel Desk Inquiry"

        cards = [
            {
                "kind": "folio_summary",
                "data": {"booking_number": "BK-1048", "guest_name": "Rajesh Sharma"},
            }
        ]
        ent = extract_entities("Check room 204 and BK-1048", cards)
        assert "BK-1048" in ent["bookings"]
        assert "204" in ent["rooms"]
        assert "Rajesh Sharma" in ent["guests"]

        merged = merge_entity_memory({"rooms": ["101", "204"]}, ent)
        assert merged["rooms"][:2] == ["204", "101"]

    def test_dispatch_rejects_disallowed_tool_cleanly(self) -> None:
        import asyncio
        from unittest.mock import AsyncMock

        anchor = build_temporal_anchor("Asia/Kolkata")
        res = asyncio.run(
            dispatch_domain_tool(
                AsyncMock(),
                _owner_tenant("checkin_only"),
                anchor,
                "workforce_domain",
                "{}",
            )
        )
        assert "not permitted" in res.json_text

    def test_plain_stream_messages_merges_into_single_system_prompt(self) -> None:
        raw = [
            {"role": "system", "content": "Base prompt"},
            {"role": "user", "content": "What plans exist?"},
            {"role": "assistant", "tool_calls": [{"id": "c1", "type": "function"}]},
            {"role": "tool", "tool_call_id": "c1", "content": '{"plans": ["1M", "3M"]}'},
        ]
        plain = _build_plain_stream_messages(raw)
        system_msgs = [m for m in plain if m["role"] == "system"]
        assert len(system_msgs) == 1
        assert "Base prompt" in system_msgs[0]["content"]
        assert "LIVE HOTEL TOOL RESULTS" in system_msgs[0]["content"]
        assert all(m["role"] != "tool" for m in plain)

    def test_compact_history_messages_trims_older_and_keeps_latest(self) -> None:
        long_table = "A" * 800
        latest = "B" * 800
        compacted = compact_history_messages(
            [
                ("user", "Q1"),
                ("assistant", long_table),
                ("user", "Q2"),
                ("assistant", latest),
            ]
        )
        assert len(compacted) == 4
        assert len(compacted[1]["content"]) < 500
        assert compacted[3]["content"] == latest

    def test_stream_answer_retries_rate_limit_and_uses_fallback_models(
        self, monkeypatch
    ) -> None:
        import asyncio
        from types import SimpleNamespace

        import httpx

        calls: list[str] = []

        class _FakeStreamResp:
            def __init__(self, status_code: int, lines: list[str] | None = None) -> None:
                self.status_code = status_code
                self.headers = {"retry-after": "0.01"}
                self._lines = lines or []

            async def __aenter__(self) -> _FakeStreamResp:
                return self

            async def __aexit__(self, *args: object) -> None:
                return None

            async def aread(self) -> bytes:
                return b"error"

            async def aiter_lines(self):  # type: ignore[no-untyped-def]
                for ln in self._lines:
                    yield ln

        class _FakeAsyncHttp:
            def stream(self, method: str, url: str, headers: dict, json: dict):  # type: ignore[no-untyped-def]
                model = json["model"]
                calls.append(model)
                if len(calls) <= 2:
                    return _FakeStreamResp(429)
                return _FakeStreamResp(
                    200,
                    [
                        'data: {"choices": [{"delta": {"content": "Hello owner"}}]}',
                        "data: [DONE]",
                    ],
                )

        from app.services.assistant import groq_client as gc

        monkeypatch.setattr(
            gc,
            "get_settings",
            lambda: SimpleNamespace(
                groq_api_key="test-key",
                groq_base_url="https://api.groq.com/openai/v1",
                groq_model="model-a",
                groq_fallback_model="model-b",
                groq_fast_fallback_model="model-c",
                groq_timeout_seconds=10.0,
            ),
        )
        monkeypatch.setattr(gc, "_MAX_RETRY_AFTER_SECONDS", 0.01)
        monkeypatch.setattr(gc, "_DEFAULT_RETRY_AFTER_SECONDS", 0.01)

        async def _collect() -> str:
            client = GroqClient(http_client=_FakeAsyncHttp())  # type: ignore[arg-type]
            parts: list[str] = []
            async for delta, _ in client.stream_answer(
                messages=[{"role": "user", "content": "hi"}]
            ):
                if delta:
                    parts.append(delta)
            return "".join(parts)

        text = asyncio.run(_collect())
        assert text == "Hello owner"
        assert calls == ["model-a", "model-a", "model-b"]
        _ = httpx.HTTPError  # keep import checked cleanly

    def test_stream_answer_rate_limit_plus_413_preserves_429(self, monkeypatch) -> None:
        import asyncio
        from types import SimpleNamespace

        import pytest

        from app.core.errors import AppError
        from app.services.assistant import groq_client as gc

        class _FakeStreamResp:
            def __init__(self, status_code: int) -> None:
                self.status_code = status_code
                self.headers = {"retry-after": "0.01"}

            async def __aenter__(self) -> _FakeStreamResp:
                return self

            async def __aexit__(self, *args: object) -> None:
                return None

            async def aread(self) -> bytes:
                return b"limit exceeded"

        class _FakeHttp:
            def stream(self, method: str, url: str, headers: dict, json: dict):  # type: ignore[no-untyped-def]
                if json["model"] == "model-8b-instant":
                    return _FakeStreamResp(413)
                return _FakeStreamResp(429)

        monkeypatch.setattr(
            gc,
            "get_settings",
            lambda: SimpleNamespace(
                groq_api_key="test-key",
                groq_base_url="https://api.groq.com/openai/v1",
                groq_model="model-a",
                groq_fallback_model="model-b",
                groq_fast_fallback_model="model-8b-instant",
                groq_timeout_seconds=10.0,
            ),
        )
        monkeypatch.setattr(gc, "_MAX_RETRY_AFTER_SECONDS", 0.01)
        monkeypatch.setattr(gc, "_DEFAULT_RETRY_AFTER_SECONDS", 0.01)

        async def _run() -> None:
            client = GroqClient(http_client=_FakeHttp())  # type: ignore[arg-type]
            async for _ in client.stream_answer(messages=[{"role": "user", "content": "hi"}]):
                pass

        with pytest.raises(AppError) as exc_info:
            asyncio.run(_run())
        assert exc_info.value.code == "assistant_rate_limited"
        assert exc_info.value.status_code == 429

    def test_stream_answer_compacts_and_retries_on_413_and_empty_stream_fallback(
        self, monkeypatch
    ) -> None:
        import asyncio
        from types import SimpleNamespace

        from app.services.assistant import groq_client as gc

        seen_payloads: list[dict] = []

        class _FakeStreamResp:
            def __init__(self, status_code: int, lines: list[str] | None = None) -> None:
                self.status_code = status_code
                self.headers = {}
                self._lines = lines or []

            async def __aenter__(self) -> _FakeStreamResp:
                return self

            async def __aexit__(self, *args: object) -> None:
                return None

            async def aread(self) -> bytes:
                return b"payload too large"

            async def aiter_lines(self):  # type: ignore[no-untyped-def]
                for ln in self._lines:
                    yield ln

        class _FakeHttp:
            def __init__(self) -> None:
                self.idx = 0

            def stream(self, method: str, url: str, headers: dict, json: dict):  # type: ignore[no-untyped-def]
                seen_payloads.append(json)
                self.idx += 1
                if self.idx == 1:
                    # First model returns 200 with zero content delta (e.g. reasoning-only)
                    return _FakeStreamResp(200, ["data: [DONE]"])
                if self.idx == 2:
                    # Second model hits 413 once, then succeeds after automatic compaction
                    return _FakeStreamResp(413)
                return _FakeStreamResp(
                    200,
                    [
                        'data: {"choices": [{"delta": {"content": "Closing Rs. 1731"}}]}',
                        "data: [DONE]",
                    ],
                )

        monkeypatch.setattr(
            gc,
            "get_settings",
            lambda: SimpleNamespace(
                groq_api_key="test-key",
                groq_base_url="https://api.groq.com/openai/v1",
                groq_model="model-a",
                groq_fallback_model="model-b",
                groq_fast_fallback_model="model-8b-instant",
                groq_timeout_seconds=10.0,
            ),
        )

        big_sys = "X" * 8000

        async def _collect() -> str:
            client = GroqClient(http_client=_FakeHttp())  # type: ignore[arg-type]
            parts: list[str] = []
            async for delta, _ in client.stream_answer(
                messages=[
                    {"role": "system", "content": big_sys},
                    {"role": "user", "content": "Show daily closing"},
                ]
            ):
                if delta:
                    parts.append(delta)
            return "".join(parts)

        assert asyncio.run(_collect()) == "Closing Rs. 1731"
        assert len(seen_payloads) == 3
        assert len(seen_payloads[2]["messages"][0]["content"]) < 3100
        assert seen_payloads[2]["max_tokens"] <= 600

    def test_fallback_summary_and_round_skip_and_permissions(self) -> None:
        from uuid import uuid4

        from app.core.permissions import RoleCode
        from app.core.tenant import TenantContext
        from app.services.assistant.domain_agents import ToolExecResult
        from app.services.assistant.fallback import (
            format_tool_fallback_summary,
            infer_fallback_tool,
            needs_followup_round,
        )

        closing_res = ToolExecResult(
            tool_name="ops_expenses_domain",
            domain_label="Daily Closing",
            json_text=(
                '{"business_date":"2026-12-06","status":"open","total_revenue":"1731.00",'
                '"cash_collected":"0.00","upi_collected":"1731.00","cash_balance":"0.00",'
                '"total_expenses":"0.00","refunds_total":"0.00","dues_total":"35875.00",'
                '"checkins_count":2,"checkouts_count":1,"current_guests_count":5}'
            ),
        )
        assert not needs_followup_round(
            "Show today's daily closing & cash balance", [closing_res]
        )
        assert needs_followup_round(
            "Show available rooms tonight and today's arrivals", [closing_res]
        )
        summary = format_tool_fallback_summary(
            [("ops_expenses_domain", closing_res)], []
        )
        assert "Rs. 1731.00" in summary
        assert "Rs. 35875.00" in summary
        assert "<br" not in summary

        owner_full = TenantContext(
            user_id=uuid4(),
            is_super_admin=False,
            hotel_id=uuid4(),
            role=RoleCode.OWNER,
            access_mode="full",
        )
        inferred = infer_fallback_tool("Show today's daily closing & cash balance", owner_full)
        assert inferred == ("ops_expenses_domain", {"action": "daily_closing"})

        rooms_only_tenant = TenantContext(
            user_id=uuid4(),
            is_super_admin=False,
            hotel_id=uuid4(),
            role=RoleCode.OWNER,
            access_mode="checkin_only",
        )
        assert infer_fallback_tool("Show today's daily closing", rooms_only_tenant) is None

    def test_historical_previous_month_anchor_date_parsing_and_fallback(self) -> None:
        from datetime import UTC, date, datetime
        from uuid import uuid4

        from app.core.permissions import RoleCode
        from app.core.tenant import TenantContext
        from app.services.assistant.domain_agents import (
            ToolExecResult,
            _date_window,
            _parse_date,
        )
        from app.services.assistant.fallback import (
            format_tool_fallback_summary,
            infer_fallback_tool,
        )
        from app.services.assistant.temporal import build_temporal_anchor

        # Jan 15, 2027 IST -> previous month rolls cleanly into Dec 2026
        jan_anchor = build_temporal_anchor(
            "Asia/Kolkata", now_utc=datetime(2027, 1, 15, 6, 0, tzinfo=UTC)
        )
        assert jan_anchor.prev_month_start == date(2026, 12, 1)
        assert jan_anchor.prev_month_end == date(2026, 12, 31)
        prompt_block = jan_anchor.to_prompt_block()
        assert "2026-12-01 to 2026-12-31" in prompt_block
        assert "HISTORICAL DATA RULE" in prompt_block

        # Flexible _parse_date & _date_window
        assert _parse_date("2026-11", jan_anchor.hotel_today, is_end=False) == date(2026, 11, 1)
        assert _parse_date("2026-11", jan_anchor.hotel_today, is_end=True) == date(2026, 11, 30)
        assert _parse_date("15/11/2026", jan_anchor.hotel_today) == date(2026, 11, 15)
        assert _parse_date("prev_month_start", jan_anchor.hotel_today, anchor=jan_anchor) == date(
            2026, 12, 1
        )
        f_d, t_d = _date_window(
            "2026-11", None, jan_anchor.month_start, jan_anchor.hotel_today, jan_anchor
        )
        assert (f_d, t_d) == (date(2026, 11, 1), date(2026, 11, 30))

        # Historical intent inference resolves last month / specific month / yesterday
        owner_full = TenantContext(
            user_id=uuid4(),
            is_super_admin=False,
            hotel_id=uuid4(),
            role=RoleCode.OWNER,
            access_mode="full",
        )
        assert infer_fallback_tool(
            "Show last month expenses", owner_full, anchor=jan_anchor
        ) == (
            "ops_expenses_domain",
            {"action": "expense_summary", "from_date": "2026-12-01", "to_date": "2026-12-31"},
        )
        assert infer_fallback_tool(
            "Show staff attendance for previous month", owner_full, anchor=jan_anchor
        ) == (
            "workforce_domain",
            {
                "action": "attendance_history",
                "from_date": "2026-12-01",
                "to_date": "2026-12-31",
            },
        )
        assert infer_fallback_tool(
            "Show bookings for November 2026", owner_full, anchor=jan_anchor
        ) == (
            "bookings_stay_domain",
            {"action": "list_bookings", "from_date": "2026-11-01", "to_date": "2026-11-30"},
        )
        assert infer_fallback_tool(
            "Show yesterday's daily closing", owner_full, anchor=jan_anchor
        ) == (
            "ops_expenses_domain",
            {"action": "daily_closing", "business_date": "2027-01-14"},
        )

        # Fallback formatter summarizes attendance_history & historical expenses cleanly
        hist_res = ToolExecResult(
            tool_name="workforce_domain",
            domain_label="Staff Attendance History",
            json_text=(
                '{"from_date":"2026-12-01","to_date":"2026-12-31",'
                '"total_records":42,"late_entries_in_sample":5,'
                '"early_outs_in_sample":1,"records":[]}'
            ),
        )
        hist_txt = format_tool_fallback_summary([("workforce_domain", hist_res)], [])
        assert "2026-12-01 to 2026-12-31" in hist_txt
        assert "42 attendance record(s)" in hist_txt
