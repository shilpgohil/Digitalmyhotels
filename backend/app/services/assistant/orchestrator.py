"""LLM-driven multi-tool SSE orchestrator for the Hotel Owner Read-Only Concierge."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.tenant import TenantContext
from app.repositories.hotels import get_hotel
from app.schemas.assistant import AssistantStreamRequest
from app.services.assistant import memory
from app.services.assistant.domain_agents import (
    ToolExecResult,
    build_allowed_tools,
    dispatch_domain_tool,
)
from app.services.assistant.fallback import (
    format_tool_fallback_summary,
    infer_fallback_tool,
    needs_followup_round,
)
from app.services.assistant.groq_client import GroqClient
from app.services.assistant.temporal import TemporalAnchor, build_temporal_anchor

_MAX_TOOL_ROUNDS = 2
_MAX_TOOL_CONTEXT_CHARS = 9000

_DEFAULT_SUGGESTIONS = [
    "Show available rooms tonight",
    "Show today's daily closing & cash balance",
    "List current in-house guests with pending dues",
]


def _sse_frame(event: str, payload: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(payload, ensure_ascii=True)}\n\n"


def _build_system_prompt(
    *,
    hotel_name: str,
    access_mode: str,
    anchor: TemporalAnchor,
    entity_memory: dict[str, Any] | None,
    page_context: dict[str, Any] | None,
) -> str:
    mem_parts: list[str] = []
    if entity_memory:
        for k in ("bookings", "rooms", "guests"):
            vals = entity_memory.get(k) or []
            if vals:
                mem_parts.append(f"{k}: {', '.join(str(v) for v in vals)}")
    mem_block = "; ".join(mem_parts) if mem_parts else "none yet"
    ctx_block = json.dumps(page_context, ensure_ascii=True) if page_context else "none"

    return (
        f"You are DigitalMyHotels DMH Intelligence, a precise operational assistant "
        f"for the Hotel Owner of '{hotel_name}' (plan access_mode='{access_mode}').\n\n"
        f"{anchor.to_prompt_block()}\n\n"
        "LANGUAGE POLICY (STRICT):\n"
        "- You MUST understand queries written in English, Hindi (Devanagari), or Hinglish.\n"
        "- You MUST ALWAYS reply, summarize, and reason strictly in clear ENGLISH ONLY.\n"
        "- NEVER reply in Hindi, Hinglish, or any other language.\n\n"
        "OPERATIONAL RULES:\n"
        "1. You are strictly READ-ONLY. Never claim you modified a booking, checked someone "
        "in/out, collected payment, or changed room status. If the owner asks to perform a write "
        "action, fetch the relevant live facts and politely tell them which screen/action to use.\n"
        "2. Always ground numbers, currency (Rs. / ₹), plan prices, features, room statuses, "
        "and guest counts strictly in live tool outputs — never invent, extrapolate, or guess "
        "any price, plan feature, or figure not returned by a tool. If a detail is missing from "
        "tool output, state clearly that it is not available.\n"
        "3. Keep answers crisp, structured, and scannable for a busy hotel owner. "
        "NEVER output raw HTML tags (<br>, <br/>, <b>, <strong>, <ul>, <ol>, <li>, <p>) "
        "anywhere in your response or Markdown table cells; inside table cells separate "
        "multiple items cleanly with commas or semicolons.\n"
        "4. Never expose raw encrypted IDs or sensitive credentials.\n"
        "5. HISTORICAL ACCESS: You have FULL read access to all previous months and past dates "
        "in the database via tool parameters (`from_date`, `to_date`, `business_date`, `on_date`, "
        "`target_date`). NEVER claim you cannot access previous month or past date data — always "
        "query the matching tool with exact YYYY-MM-DD dates first.\n\n"
        f"THREAD ENTITY MEMORY: {mem_block}\n"
        f"ACTIVE SCREEN CONTEXT: {ctx_block}\n"
    )


def _build_plain_stream_messages(llm_messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Collapse tool_calls/tool messages into the single initial system message."""
    tool_context_parts: list[str] = []
    non_system: list[dict[str, Any]] = []
    system_content = ""

    for msg in llm_messages:
        role = str(msg.get("role") or "")
        if role == "assistant" and msg.get("tool_calls"):
            continue
        if role == "tool":
            text = str(msg.get("content") or "").strip()
            if text:
                tool_context_parts.append(text)
            continue
        if role == "system":
            text = str(msg.get("content") or "").strip()
            if text:
                system_content = f"{system_content}\n\n{text}".strip() if system_content else text
            continue
        text = str(msg.get("content") or "").strip()
        if not text:
            continue
        if non_system and non_system[-1]["role"] == role:
            non_system[-1] = {"role": role, "content": f"{non_system[-1]['content']}\n{text}"}
        else:
            non_system.append({"role": role, "content": text})

    if tool_context_parts:
        joined_tools = "\n---\n".join(tool_context_parts)
        if len(joined_tools) > _MAX_TOOL_CONTEXT_CHARS:
            joined_tools = f"{joined_tools[: _MAX_TOOL_CONTEXT_CHARS - 3]}..."
        tool_block = f"LIVE HOTEL TOOL RESULTS (use these exact facts and numbers):\n{joined_tools}"
        system_content = (
            f"{system_content}\n\n{tool_block}".strip() if system_content else tool_block
        )

    result: list[dict[str, Any]] = []
    if system_content:
        result.append({"role": "system", "content": system_content})
    result.extend(non_system)
    return result


async def stream_assistant_turn(
    db: AsyncSession,
    tenant: TenantContext,
    body: AssistantStreamRequest,
    *,
    is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    groq_client: GroqClient | None = None,
) -> AsyncIterator[str]:
    """Run the bounded LLM-driven multi-tool orchestration and yield typed SSE frames."""
    hotel_id = tenant.require_hotel()
    hotel = await get_hotel(db, hotel_id)
    anchor = build_temporal_anchor(hotel.timezone)

    thread, _is_new = await memory.get_or_create_thread(
        db,
        tenant,
        thread_id=body.thread_id,
        first_message=body.message,
    )
    yield _sse_frame("meta", {"thread_id": str(thread.id), "title": thread.title})

    page_ctx_dict = body.page_context.model_dump(mode="json") if body.page_context else None
    history_msgs = await memory.load_prompt_window(db, thread)
    system_prompt = _build_system_prompt(
        hotel_name=hotel.name,
        access_mode=tenant.access_mode,
        anchor=anchor,
        entity_memory=thread.entity_memory_json,
        page_context=page_ctx_dict,
    )

    llm_messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        *history_msgs,
        {"role": "user", "content": body.message},
    ]

    client = groq_client or GroqClient()
    allowed_tools = build_allowed_tools(tenant)

    traces: list[dict[str, Any]] = []
    cards: list[dict[str, Any]] = []
    collected_suggestions: list[str] = []
    executed_tools: list[tuple[str, ToolExecResult]] = []
    tokens_used = 0
    direct_answer: str | None = None

    async def _run_tool_call(
        fn_name: str, raw_args: str, tc_id: str
    ) -> AsyncIterator[str | ToolExecResult]:
        t0 = time.perf_counter()
        yield _sse_frame(
            "trace",
            {
                "agent": fn_name,
                "step": fn_name,
                "label": f"Querying {fn_name.replace('_domain', '').replace('_', ' & ')}...",
                "status": "running",
            },
        )
        exec_res = await dispatch_domain_tool(db, tenant, anchor, fn_name, raw_args)
        elapsed_ms = int((time.perf_counter() - t0) * 1000)

        trace_item = {
            "agent": fn_name,
            "step": fn_name,
            "label": exec_res.domain_label,
            "status": "done",
            "duration_ms": elapsed_ms,
        }
        traces.append(trace_item)
        yield _sse_frame("trace", trace_item)

        for card in exec_res.cards:
            cards.append(card)
            yield _sse_frame("card", card)

        for sug in exec_res.suggestions:
            if sug not in collected_suggestions:
                collected_suggestions.append(sug)

        executed_tools.append((fn_name, exec_res))
        llm_messages.append(
            {
                "role": "tool",
                "tool_call_id": tc_id,
                "content": exec_res.json_text,
            }
        )
        yield exec_res

    try:
        # Bounded tool-calling rounds (non-streaming JSON tool resolution)
        for _round in range(_MAX_TOOL_ROUNDS):
            if is_disconnected is not None and await is_disconnected():
                return

            try:
                res = await client.complete_with_tools(
                    messages=llm_messages,
                    tools=allowed_tools,
                )
            except AppError as exc:
                if _round > 0:
                    if exc.code == "assistant_rate_limited":
                        await asyncio.sleep(0.8)
                    break
                # Round 0 failed (e.g. Groq rate-limited) — try deterministic intent routing
                inferred = (
                    infer_fallback_tool(body.message, tenant, anchor=anchor)
                    if exc.code != "assistant_not_configured"
                    else None
                )
                if inferred is None:
                    raise
                inf_name, inf_args = inferred
                async for item in _run_tool_call(
                    inf_name, json.dumps(inf_args, ensure_ascii=True), f"fallback_{inf_name}"
                ):
                    if isinstance(item, str):
                        yield item
                break
            tokens_used += res.total_tokens

            if not res.tool_calls:
                if res.content.strip() or _round == 0:
                    direct_answer = res.content
                break

            # Sanitize tool_calls to strict OpenAI/Groq schema before Round 2
            clean_tool_calls = []
            for tc in res.tool_calls:
                fn_obj = tc.get("function") or {}
                clean_tool_calls.append(
                    {
                        "id": str(tc.get("id") or fn_obj.get("name") or "call_0"),
                        "type": "function",
                        "function": {
                            "name": str(fn_obj.get("name") or ""),
                            "arguments": str(fn_obj.get("arguments") or "{}"),
                        },
                    }
                )

            assistant_turn: dict[str, Any] = {
                "role": "assistant",
                "tool_calls": clean_tool_calls,
            }
            if res.content:
                assistant_turn["content"] = res.content
            llm_messages.append(assistant_turn)

            # Execute batched domain tool calls sequentially on the single AsyncSession
            # (safe for asyncpg + Neon 5-connection production pool)
            round_results: list[ToolExecResult] = []
            for tc in res.tool_calls:
                fn = tc.get("function") or {}
                fn_name = str(fn.get("name") or "")
                raw_args = str(fn.get("arguments") or "{}")
                tc_id = str(tc.get("id") or fn_name)
                async for item in _run_tool_call(fn_name, raw_args, tc_id):
                    if isinstance(item, str):
                        yield item
                    else:
                        round_results.append(item)

            if _round == 0 and not needs_followup_round(body.message, round_results):
                break

        # Final answer streaming (or emit direct_answer if no tool calls were needed)
        full_answer_parts: list[str] = []
        if direct_answer is not None:
            # Emit cleanly in smooth word-sized chunks when Groq already returned final prose
            words = direct_answer.split(" ")
            for idx, word in enumerate(words):
                if is_disconnected is not None and await is_disconnected():
                    break
                piece = word if idx == len(words) - 1 else f"{word} "
                full_answer_parts.append(piece)
                yield _sse_frame("delta", {"text": piece})
                await asyncio.sleep(0.015)
        else:
            # Merge tool_calls + role="tool" messages into the single initial system
            # message so strict chat templates never see two consecutive `system`
            # roles or orphan `tool` turns when `stream_answer` omits `tools`.
            plain_messages = _build_plain_stream_messages(llm_messages)

            try:
                async for delta, stream_tokens in client.stream_answer(
                    messages=plain_messages,
                    is_disconnected=is_disconnected,
                ):
                    if stream_tokens:
                        tokens_used += stream_tokens
                    if delta:
                        full_answer_parts.append(delta)
                        yield _sse_frame("delta", {"text": delta})
            except AppError:
                if not executed_tools:
                    raise
                fallback_summary = format_tool_fallback_summary(executed_tools, cards)
                if fallback_summary:
                    words = fallback_summary.split(" ")
                    for idx, word in enumerate(words):
                        if is_disconnected is not None and await is_disconnected():
                            break
                        piece = word if idx == len(words) - 1 else f"{word} "
                        full_answer_parts.append(piece)
                        yield _sse_frame("delta", {"text": piece})
                        await asyncio.sleep(0.01)

        final_text = "".join(full_answer_parts).strip()
        if not final_text:
            if executed_tools:
                final_text = format_tool_fallback_summary(executed_tools, cards)
            else:
                final_text = "I checked your hotel records, but no matching details were returned."
            yield _sse_frame("delta", {"text": final_text})

        final_suggestions = (collected_suggestions or _DEFAULT_SUGGESTIONS)[:3]
        yield _sse_frame("suggestions", {"items": final_suggestions})

        saved_msg = await memory.persist_turn(
            db,
            thread,
            user_text=body.message,
            assistant_text=final_text,
            cards=cards,
            trace=traces,
            suggestions=final_suggestions,
            page_context=page_ctx_dict,
            tokens_used=tokens_used,
        )
        await db.commit()

        yield _sse_frame(
            "done",
            {
                "thread_id": str(thread.id),
                "message_id": str(saved_msg.id),
                "tokens_used": tokens_used,
            },
        )
    except AppError as exc:
        await db.rollback()
        yield _sse_frame("error", {"code": exc.code, "message": exc.message})
    except Exception:  # noqa: BLE001
        await db.rollback()
        yield _sse_frame(
            "error",
            {
                "code": "assistant_error",
                "message": "Unable to complete your request right now. Please try again.",
            },
        )
