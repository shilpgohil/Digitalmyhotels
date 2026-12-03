from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

from app.core.permissions import Permission, RoleCode, has_permission
from app.core.tenant import TenantContext
from app.services.assistant.domain_agents import build_allowed_tools, dispatch_domain_tool
from app.services.assistant.memory import (
    build_thread_title,
    extract_entities,
    merge_entity_memory,
)
from app.services.assistant.orchestrator import _build_system_prompt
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
