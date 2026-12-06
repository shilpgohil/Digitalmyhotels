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

            async def __aenter__(self) -> "_FakeStreamResp":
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
