from __future__ import annotations

import json
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.models.room import Room, RoomType
from app.models.user import User
from app.services.assistant import orchestrator
from app.services.assistant.groq_client import GroqCompletionResult
from tests.integration.conftest import auth_headers, login, make_hotel_with_team


class _FakeGroqClient:
    """Deterministic Groq double testing multi-tool invocation + streamed prose."""

    def __init__(self) -> None:
        self.calls = 0

    async def complete_with_tools(
        self,
        *,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 1200,
    ) -> GroqCompletionResult:
        self.calls += 1
        if self.calls == 1:
            return GroqCompletionResult(
                tool_calls=[
                    {
                        "id": "call_rooms_1",
                        "type": "function",
                        "function": {
                            "name": "rooms_hk_domain",
                            "arguments": json.dumps({"action": "rooms_overview"}),
                        },
                    },
                    {
                        "id": "call_fin_1",
                        "type": "function",
                        "function": {
                            "name": "finance_gst_domain",
                            "arguments": json.dumps({"action": "payment_summary"}),
                        },
                    },
                ],
                total_tokens=140,
                model_used="openai/gpt-oss-120b",
            )
        return GroqCompletionResult(content="", tool_calls=[], total_tokens=40, model_used="openai/gpt-oss-120b")

    async def stream_answer(
        self,
        *,
        messages: list[dict[str, Any]],
        temperature: float = 0.25,
        max_tokens: int = 1400,
        is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    ) -> AsyncIterator[tuple[str, int]]:
        yield ("You have 1 available room (101) ", 0)
        yield ("and Rs. 0 collected today.", 95)


def _parse_sse(raw: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw.strip().split("\n\n"):
        ev_name = ""
        data_line = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_line = line[5:].strip()
        if ev_name and data_line:
            events.append((ev_name, json.loads(data_line)))
    return events


@pytest.mark.asyncio
async def test_assistant_owner_only_rbac_blocks_non_owners(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await make_hotel_with_team(db_session, name="RBAC Concierge Hotel")
    sa = User(
        email="sa-asst@example.org",
        full_name="Platform Admin",
        password_hash=hash_password("SuperPass123!"),
        is_super_admin=True,
    )
    db_session.add(sa)
    await db_session.commit()

    for role in ("manager", "admin", "housekeeping"):
        tok = await login(client, *fx.credentials(role))
        r1 = await client.get("/api/v1/assistant/threads", headers=auth_headers(tok))
        assert r1.status_code == 403, (role, r1.text)
        r2 = await client.post(
            "/api/v1/assistant/stream",
            headers=auth_headers(tok),
            json={"message": "Show available rooms"},
        )
        assert r2.status_code == 403, (role, r2.text)

    sa_tok = await login(client, "sa-asst@example.org", "SuperPass123!")
    r_sa = await client.get(
        "/api/v1/assistant/threads",
        headers={**auth_headers(sa_tok), "X-Hotel-Id": str(fx.hotel.id)},
    )
    assert r_sa.status_code == 403


@pytest.mark.asyncio
async def test_assistant_stream_multi_tool_persistence_and_tenant_isolation(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    fx = await make_hotel_with_team(db_session, name="Concierge Stream Hotel")
    other_fx = await make_hotel_with_team(db_session, name="Other Owner Hotel")

    rt = RoomType(hotel_id=fx.hotel.id, code="STD", name="Standard", base_price=2000)
    db_session.add(rt)
    await db_session.flush()
    db_session.add(Room(hotel_id=fx.hotel.id, room_type_id=rt.id, room_number="101", status="available"))
    await db_session.commit()

    monkeypatch.setattr(orchestrator, "GroqClient", _FakeGroqClient)

    owner_tok = await login(client, *fx.credentials("owner"))
    resp = await client.post(
        "/api/v1/assistant/stream",
        headers=auth_headers(owner_tok),
        json={"message": "Aaj available rooms aur revenue batao"},
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    names = [name for name, _ in events]
    assert names[0] == "meta"
    assert "trace" in names
    assert "card" in names
    assert "delta" in names
    assert "suggestions" in names
    assert names[-1] == "done"

    thread_id = events[0][1]["thread_id"]

    # Thread list & detail replay persisted cards + trace
    lst = await client.get("/api/v1/assistant/threads", headers=auth_headers(owner_tok))
    assert lst.status_code == 200
    assert lst.json()["total"] == 1

    det = await client.get(
        f"/api/v1/assistant/threads/{thread_id}", headers=auth_headers(owner_tok)
    )
    assert det.status_code == 200
    msgs = det.json()["messages"]
    assert len(msgs) == 2
    assert msgs[0]["role"] == "user"
    assert msgs[1]["role"] == "assistant"
    assert msgs[1]["cards_json"]

    # Other hotel's owner cannot access or delete this thread
    other_tok = await login(client, *other_fx.credentials("owner"))
    cross = await client.get(
        f"/api/v1/assistant/threads/{thread_id}", headers=auth_headers(other_tok)
    )
    assert cross.status_code == 404

    del_resp = await client.delete(
        f"/api/v1/assistant/threads/{thread_id}", headers=auth_headers(owner_tok)
    )
    assert del_resp.status_code == 204
