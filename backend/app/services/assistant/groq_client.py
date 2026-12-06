"""Async httpx client for Groq OpenAI-compatible Chat Completions + SSE streaming."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.core.config import Settings, get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)

_SHARED_CLIENT: httpx.AsyncClient | None = None
_MAX_RETRY_AFTER_SECONDS = 2.5
_DEFAULT_RETRY_AFTER_SECONDS = 1.2


def get_groq_http_client() -> httpx.AsyncClient:
    """Reuse a single async connection pool across requests (low Render RAM)."""
    global _SHARED_CLIENT
    if _SHARED_CLIENT is None or _SHARED_CLIENT.is_closed:
        settings = get_settings()
        _SHARED_CLIENT = httpx.AsyncClient(
            timeout=httpx.Timeout(min(settings.groq_timeout_seconds, 25.0), connect=8.0),
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=4),
        )
    return _SHARED_CLIENT


async def _reset_shared_client_if_pool(http_client: httpx.AsyncClient | None) -> None:
    """Discard a stale keep-alive pool after a transport/socket error."""
    global _SHARED_CLIENT
    if http_client is not None:
        return
    if _SHARED_CLIENT is not None:
        old = _SHARED_CLIENT
        _SHARED_CLIENT = None
        try:
            await old.aclose()
        except Exception:  # noqa: BLE001
            pass


def _retry_delay_seconds(resp: httpx.Response) -> float:
    raw = (resp.headers.get("retry-after") or "").strip()
    if raw:
        try:
            parsed = float(raw)
            if parsed > 0:
                return min(parsed, _MAX_RETRY_AFTER_SECONDS)
        except ValueError:
            pass
    return _DEFAULT_RETRY_AFTER_SECONDS


def _models_for(settings: Settings, *, include_fast: bool) -> list[str]:
    candidates = [settings.groq_model, settings.groq_fallback_model]
    if include_fast:
        candidates.append(settings.groq_fast_fallback_model)
    unique: list[str] = []
    for m in candidates:
        cleaned = (m or "").strip()
        if cleaned and cleaned not in unique:
            unique.append(cleaned)
    return unique


def _is_compact_model(model: str) -> bool:
    low = model.lower()
    return "8b" in low or "instant" in low or "7b" in low


def _compact_messages_for_budget(
    messages: list[dict[str, Any]], *, max_system_chars: int = 5000
) -> list[dict[str, Any]]:
    """Shrink system + older turns so smaller/faster fallback models never hit 413 TPM limits."""
    system_msgs = [m for m in messages if m.get("role") == "system"]
    other_msgs = [m for m in messages if m.get("role") != "system"]
    compacted: list[dict[str, Any]] = []
    if system_msgs:
        sys_text = str(system_msgs[0].get("content") or "")
        if len(sys_text) > max_system_chars:
            sys_text = f"{sys_text[: max_system_chars - 18]}\n...[truncated]"
        compacted.append({"role": "system", "content": sys_text})
    if len(other_msgs) > 2:
        other_msgs = other_msgs[-2:]
    compacted.extend(other_msgs)
    return compacted


@dataclass
class GroqCompletionResult:
    content: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    total_tokens: int = 0
    model_used: str = ""


class GroqClient:
    """Thin async wrapper around Groq's OpenAI-compatible `/chat/completions`."""

    def __init__(self, http_client: httpx.AsyncClient | None = None) -> None:
        self._http = http_client

    def _client(self) -> httpx.AsyncClient:
        return self._http if self._http is not None else get_groq_http_client()

    def _headers(self) -> dict[str, str]:
        api_key = get_settings().groq_api_key.strip()
        if not api_key:
            raise AppError(
                "assistant_not_configured",
                "DMH Intelligence is not configured on this server.",
                status_code=503,
            )
        return {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }

    async def complete_with_tools(
        self,
        *,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 1200,
    ) -> GroqCompletionResult:
        """Non-streaming completion used for tool-selection rounds."""
        settings = get_settings()
        url = f"{settings.groq_base_url.rstrip('/')}/chat/completions"
        models_to_try = _models_for(settings, include_fast=False)
        deadline = time.monotonic() + 28.0

        last_err: Exception | None = None
        saw_rate_limit = False
        saw_server_error = False
        for model in models_to_try:
            if time.monotonic() >= deadline:
                break
            payload: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "stream": False,
            }
            if tools:
                payload["tools"] = tools
                payload["tool_choice"] = "auto"

            for attempt in range(2):
                if time.monotonic() >= deadline:
                    break
                try:
                    resp = await self._client().post(url, headers=self._headers(), json=payload)
                except httpx.TransportError as exc:
                    last_err = exc
                    logger.warning(
                        "Groq transport error on %s (attempt %s): %s", model, attempt + 1, exc
                    )
                    await _reset_shared_client_if_pool(self._http)
                    if attempt == 0 and time.monotonic() + 0.5 < deadline:
                        await asyncio.sleep(0.35)
                        continue
                    break
                except httpx.HTTPError as exc:
                    last_err = exc
                    logger.warning("Groq network error on %s: %s", model, exc)
                    break

                if resp.status_code == 429:
                    saw_rate_limit = True
                    delay = _retry_delay_seconds(resp)
                    logger.warning(
                        "Groq 429 rate-limit on %s (attempt %s); waiting %.2fs",
                        model,
                        attempt + 1,
                        delay,
                    )
                    last_err = AppError(
                        "assistant_rate_limited",
                        "AI service is momentarily busy due to high usage. "
                        "Please try again in a few seconds.",
                        status_code=429,
                    )
                    if attempt == 0 and time.monotonic() + delay + 1.0 < deadline:
                        await asyncio.sleep(delay)
                        continue
                    break

                if resp.status_code >= 400:
                    if resp.status_code >= 500:
                        saw_server_error = True
                    logger.error("Groq HTTP %s on %s: %s", resp.status_code, model, resp.text[:400])
                    last_err = AppError(
                        "assistant_upstream_error",
                        "Could not reach DMH Intelligence right now. Please try again.",
                        status_code=502,
                    )
                    break

                data = resp.json()
                choice = (data.get("choices") or [{}])[0]
                msg = choice.get("message") or {}
                usage = data.get("usage") or {}
                return GroqCompletionResult(
                    content=(msg.get("content") or "").strip(),
                    tool_calls=list(msg.get("tool_calls") or []),
                    total_tokens=int(usage.get("total_tokens") or 0),
                    model_used=model,
                )

        if saw_rate_limit:
            raise AppError(
                "assistant_rate_limited",
                "AI service is momentarily busy due to high usage. "
                "Please try again in a few seconds.",
                status_code=429,
            )
        if saw_server_error or isinstance(last_err, AppError):
            if isinstance(last_err, AppError):
                raise last_err
            raise AppError(
                "assistant_upstream_error",
                "Could not reach DMH Intelligence right now. Please try again.",
                status_code=502,
            )
        raise AppError(
            "assistant_unavailable",
            "DMH Intelligence is temporarily unavailable.",
            status_code=503,
        )

    async def stream_answer(
        self,
        *,
        messages: list[dict[str, Any]],
        temperature: float = 0.25,
        max_tokens: int = 1600,
        is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    ) -> AsyncIterator[tuple[str, int]]:
        """Yield `(text_delta, total_tokens_if_final)` from Groq SSE stream."""
        settings = get_settings()
        url = f"{settings.groq_base_url.rstrip('/')}/chat/completions"
        models_to_try = _models_for(settings, include_fast=True)
        deadline = time.monotonic() + 30.0

        saw_rate_limit = False
        saw_server_error = False
        last_status: int | None = None

        for model in models_to_try:
            if time.monotonic() >= deadline:
                break
            active_messages = (
                _compact_messages_for_budget(messages, max_system_chars=5000)
                if _is_compact_model(model)
                else messages
            )
            active_max_tokens = min(max_tokens, 800) if _is_compact_model(model) else max_tokens

            for attempt in range(2):
                if time.monotonic() >= deadline:
                    break
                payload: dict[str, Any] = {
                    "model": model,
                    "messages": active_messages,
                    "temperature": temperature,
                    "max_tokens": active_max_tokens,
                    "stream": True,
                }
                try:
                    async with self._client().stream(
                        "POST", url, headers=self._headers(), json=payload
                    ) as resp:
                        if resp.status_code == 429:
                            saw_rate_limit = True
                            last_status = 429
                            delay = _retry_delay_seconds(resp)
                            logger.warning(
                                "Groq stream 429 on %s (attempt %s); waiting %.2fs",
                                model,
                                attempt + 1,
                                delay,
                            )
                            if attempt == 0 and time.monotonic() + delay + 1.0 < deadline:
                                await asyncio.sleep(delay)
                                continue
                            break
                        if resp.status_code == 413:
                            last_status = 413
                            raw = await resp.aread()
                            logger.warning(
                                "Groq stream 413 on %s (attempt %s): %s",
                                model,
                                attempt + 1,
                                raw[:300],
                            )
                            if attempt == 0:
                                active_messages = _compact_messages_for_budget(
                                    active_messages, max_system_chars=3000
                                )
                                active_max_tokens = min(active_max_tokens, 600)
                                continue
                            break
                        if resp.status_code >= 400:
                            last_status = resp.status_code
                            if resp.status_code >= 500:
                                saw_server_error = True
                            raw = await resp.aread()
                            logger.error(
                                "Groq stream %s on %s: %s",
                                resp.status_code,
                                model,
                                raw[:400],
                            )
                            break

                        tokens_total = 0
                        yielded_any = False
                        stream_err = False
                        async for raw_line in resp.aiter_lines():
                            if is_disconnected is not None and await is_disconnected():
                                return
                            line = raw_line.strip()
                            if not line or not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if data_str == "[DONE]":
                                break
                            try:
                                chunk = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue
                            if chunk.get("error"):
                                err_msg = str((chunk.get("error") or {}).get("message") or "")
                                logger.warning("Groq mid-stream error on %s: %s", model, err_msg)
                                if "rate" in err_msg.lower() or "429" in err_msg:
                                    saw_rate_limit = True
                                else:
                                    saw_server_error = True
                                stream_err = True
                                break
                            x_groq = chunk.get("x_groq") or {}
                            usage = chunk.get("usage") or x_groq.get("usage") or {}
                            if usage.get("total_tokens"):
                                tokens_total = int(usage["total_tokens"])
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            delta = (choices[0].get("delta") or {}).get("content")
                            if delta:
                                yielded_any = True
                                yield (delta, 0)

                        if yielded_any:
                            yield ("", tokens_total)
                            return
                        if not stream_err:
                            logger.warning(
                                "Groq stream completed with empty content on %s; trying fallback.",
                                model,
                            )
                        break
                except httpx.TransportError as exc:
                    logger.warning(
                        "Groq stream transport error on %s (attempt %s): %s",
                        model,
                        attempt + 1,
                        exc,
                    )
                    await _reset_shared_client_if_pool(self._http)
                    if attempt == 0 and time.monotonic() + 0.5 < deadline:
                        await asyncio.sleep(0.35)
                        continue
                    break
                except httpx.HTTPError as exc:
                    logger.warning("Groq stream network error on %s: %s", model, exc)
                    break

        if saw_rate_limit:
            raise AppError(
                "assistant_rate_limited",
                "AI service is momentarily busy due to high usage. Please retry in a few seconds.",
                status_code=429,
            )
        if saw_server_error or (last_status is not None and last_status >= 500):
            raise AppError(
                "assistant_upstream_error",
                "AI provider returned a temporary server error. Please try again.",
                status_code=502,
            )
        if last_status == 413:
            raise AppError(
                "assistant_payload_too_large",
                "Too much data was requested at once. Please narrow your date range or question.",
                status_code=413,
            )
        raise AppError(
            "assistant_unavailable",
            "Unable to reach DMH Intelligence right now. Please try again.",
            status_code=503,
        )
