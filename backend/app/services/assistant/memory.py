"""PostgreSQL thread & entity memory manager for the Partner Owner Concierge."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import NotFoundError
from app.core.tenant import TenantContext
from app.models.assistant import AssistantMessage, AssistantThread

_BOOKING_NUM_RE = re.compile(r"\b[A-Z]{2,5}-\d{1,8}\b")
_ROOM_NUM_RE = re.compile(r"\b(?:room\s*#?|rm\s*)(\d{1,4}[A-Z]?)\b", re.IGNORECASE)

_CONTEXT_WINDOW_MESSAGES = 6
_OLDER_TURN_CHAR_LIMIT = 450


def build_thread_title(first_message: str) -> str:
    """Create a crisp 3–6 word English-safe title from the first user prompt."""
    cleaned = re.sub(r"\s+", " ", first_message).strip()
    # Keep ASCII-readable snippet if Hinglish/English; fallback cleanly for pure non-ASCII
    ascii_only = cleaned.encode("ascii", "ignore").decode("ascii").strip()
    candidate = ascii_only if len(ascii_only) >= 4 else "Hotel Desk Inquiry"
    words = candidate.split()[:7]
    title = " ".join(words).rstrip(".,!?;:")
    if len(candidate.split()) > 7:
        title += "..."
    return (title or "Hotel Desk Inquiry")[:150]


def extract_entities(text: str, cards: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Deterministically capture booking numbers, room numbers, and guest names."""
    bookings: list[str] = []
    rooms: list[str] = []
    guests: list[str] = []

    for m in _BOOKING_NUM_RE.findall(text.upper()):
        if m not in bookings:
            bookings.append(m)
    for m in _ROOM_NUM_RE.findall(text):
        val = m.upper()
        if val not in rooms:
            rooms.append(val)

    for card in cards or []:
        payload = card.get("data") or {}
        if isinstance(payload, dict):
            bn = payload.get("booking_number")
            if isinstance(bn, str) and bn and bn not in bookings:
                bookings.append(bn)
            gn = payload.get("guest_name")
            if isinstance(gn, str) and gn and gn not in guests:
                guests.append(gn)
            for item in payload.get("items") or []:
                if isinstance(item, dict):
                    rn = item.get("room_number")
                    if isinstance(rn, str) and rn and rn not in rooms:
                        rooms.append(rn)
                    ibn = item.get("booking_number")
                    if isinstance(ibn, str) and ibn and ibn not in bookings:
                        bookings.append(ibn)
                    ign = item.get("guest_name")
                    if isinstance(ign, str) and ign and ign not in guests:
                        guests.append(ign)

    return {
        "bookings": bookings[:6],
        "rooms": rooms[:8],
        "guests": guests[:6],
    }


def merge_entity_memory(existing: dict[str, Any] | None, fresh: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, list[str]] = {}
    base = existing or {}
    for key, cap in (("bookings", 6), ("rooms", 8), ("guests", 6)):
        combined: list[str] = []
        for val in [*(fresh.get(key) or []), *(base.get(key) or [])]:
            if isinstance(val, str) and val and val not in combined:
                combined.append(val)
        merged[key] = combined[:cap]
    return merged


async def get_or_create_thread(
    db: AsyncSession,
    tenant: TenantContext,
    *,
    thread_id: UUID | None,
    first_message: str,
) -> tuple[AssistantThread, bool]:
    hotel_id = tenant.require_hotel()
    if thread_id is not None:
        row = (
            await db.execute(
                select(AssistantThread).where(
                    AssistantThread.id == thread_id,
                    AssistantThread.hotel_id == hotel_id,
                    AssistantThread.user_id == tenant.user_id,
                )
            )
        ).scalar_one_or_none()
        if row is None:
            raise NotFoundError("Conversation thread not found", code="thread_not_found")
        return row, False

    thread = AssistantThread(
        hotel_id=hotel_id,
        user_id=tenant.user_id,
        title=build_thread_title(first_message),
        entity_memory_json={},
        last_message_at=datetime.now(UTC),
    )
    db.add(thread)
    await db.flush()
    return thread, True


async def list_threads(
    db: AsyncSession,
    tenant: TenantContext,
    *,
    limit: int = 30,
    offset: int = 0,
) -> tuple[list[AssistantThread], int]:
    hotel_id = tenant.require_hotel()
    base = select(AssistantThread).where(
        AssistantThread.hotel_id == hotel_id,
        AssistantThread.user_id == tenant.user_id,
    )
    total = int(
        (await db.execute(select(func.count()).select_from(base.subquery()))).scalar_one()
    )
    rows = (
        await db.execute(
            base.order_by(AssistantThread.last_message_at.desc()).limit(limit).offset(offset)
        )
    ).scalars().all()
    return list(rows), total


async def get_thread_detail(
    db: AsyncSession,
    tenant: TenantContext,
    thread_id: UUID,
) -> tuple[AssistantThread, list[AssistantMessage]]:
    hotel_id = tenant.require_hotel()
    thread = (
        await db.execute(
            select(AssistantThread).where(
                AssistantThread.id == thread_id,
                AssistantThread.hotel_id == hotel_id,
                AssistantThread.user_id == tenant.user_id,
            )
        )
    ).scalar_one_or_none()
    if thread is None:
        raise NotFoundError("Conversation thread not found", code="thread_not_found")

    msgs = (
        await db.execute(
            select(AssistantMessage)
            .where(
                AssistantMessage.thread_id == thread.id,
                AssistantMessage.hotel_id == hotel_id,
            )
            .order_by(AssistantMessage.created_at.asc())
        )
    ).scalars().all()
    return thread, list(msgs)


async def delete_thread(
    db: AsyncSession,
    tenant: TenantContext,
    thread_id: UUID,
) -> None:
    hotel_id = tenant.require_hotel()
    thread = (
        await db.execute(
            select(AssistantThread).where(
                AssistantThread.id == thread_id,
                AssistantThread.hotel_id == hotel_id,
                AssistantThread.user_id == tenant.user_id,
            )
        )
    ).scalar_one_or_none()
    if thread is None:
        raise NotFoundError("Conversation thread not found", code="thread_not_found")
    await db.delete(thread)
    await db.flush()


async def load_prompt_window(
    db: AsyncSession,
    thread: AssistantThread,
) -> list[dict[str, str]]:
    """Return last `_CONTEXT_WINDOW_MESSAGES` alternating turns, compacting older replies."""
    rows = (
        await db.execute(
            select(AssistantMessage)
            .where(AssistantMessage.thread_id == thread.id)
            .order_by(AssistantMessage.created_at.desc())
            .limit(_CONTEXT_WINDOW_MESSAGES)
        )
    ).scalars().all()
    ordered = list(reversed(rows))
    return compact_history_messages([(m.role, m.content) for m in ordered if m.content])


def compact_history_messages(raw_turns: list[tuple[str, str]]) -> list[dict[str, str]]:
    """Normalize role alternation and truncate older verbose assistant replies."""
    cleaned: list[dict[str, str]] = []
    total = len(raw_turns)
    for idx, (role, content) in enumerate(raw_turns):
        norm_role = "assistant" if role == "assistant" else "user"
        text = content.strip()
        if not text:
            continue
        # Preserve the latest turn pair verbatim; compact older assistant tables/prose.
        is_recent = idx >= total - 2
        if norm_role == "assistant" and not is_recent and len(text) > _OLDER_TURN_CHAR_LIMIT:
            text = f"{text[: _OLDER_TURN_CHAR_LIMIT - 3].rstrip()}..."

        if cleaned and cleaned[-1]["role"] == norm_role:
            cleaned[-1]["content"] = f"{cleaned[-1]['content']}\n{text}"
        else:
            cleaned.append({"role": norm_role, "content": text})

    return cleaned


async def persist_turn(
    db: AsyncSession,
    thread: AssistantThread,
    *,
    user_text: str,
    assistant_text: str,
    cards: list[dict[str, Any]],
    trace: list[dict[str, Any]],
    suggestions: list[str],
    page_context: dict[str, Any] | None,
    tokens_used: int,
) -> AssistantMessage:
    now = datetime.now(UTC)
    db.add(
        AssistantMessage(
            thread_id=thread.id,
            hotel_id=thread.hotel_id,
            role="user",
            content=user_text,
            page_context_json=page_context,
            tokens_used=0,
        )
    )
    asst_msg = AssistantMessage(
        thread_id=thread.id,
        hotel_id=thread.hotel_id,
        role="assistant",
        content=assistant_text,
        cards_json=cards or None,
        trace_json=trace or None,
        suggestions_json=suggestions or None,
        tokens_used=tokens_used,
    )
    db.add(asst_msg)

    fresh = extract_entities(f"{user_text}\n{assistant_text}", cards)
    thread.entity_memory_json = merge_entity_memory(thread.entity_memory_json, fresh)
    thread.last_message_at = now
    await db.flush()
    return asst_msg
