"""Async httpx client for Groq OpenAI-compatible Chat Completions + SSE streaming."""

from __future__ import annotations

import asyncio
import json
import logging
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
            timeout=httpx.Timeout(settings.groq_timeout_seconds, connect=10.0),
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

        last_err: Exception | None = None
        saw_rate_limit = False
        for model in models_to_try:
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
                try:
                    resp = await self._client().post(url, headers=self._headers(), json=payload)
                except httpx.TransportError as exc:
                    last_err = exc
                    logger.warning(
                        "Groq transport error on %s (attempt %s): %s", model, attempt + 1, exc
                    )
                    await _reset_shared_client_if_pool(self._http)
                    if attempt == 0:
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
                    if attempt == 0:
                        await asyncio.sleep(delay)
                        continue
                    break

                if resp.status_code >= 400:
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

        if saw_rate_limit and isinstance(last_err, AppError):
            raise last_err
        if isinstance(last_err, AppError):
            raise last_err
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

        saw_rate_limit = False
        last_status: int | None = None

        for model in models_to_try:
            payload: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "stream": True,
            }
            for attempt in range(2):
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
                            if attempt == 0:
                                await asyncio.sleep(delay)
                                continue
                            break
                        if resp.status_code >= 400:
                            last_status = resp.status_code
                            raw = await resp.aread()
                            logger.error(
                                "Groq stream %s on %s: %s",
                                resp.status_code,
                                model,
                                raw[:400],
                            )
                            break

                        tokens_total = 0
                        async for raw_line in resp.aiter_lines():
                            if is_disconnected is not None and await is_disconnected():
                                return
                            line = raw_line.strip()
                            if not line or not line.startswith("data:"):
                                continue
                            data_str = line[5:].strip()
                            if data_str == "[DONE]":
                                yield ("", tokens_total)
                                return
                            try:
                                chunk = json.loads(data_str)
                            except json.JSONDecodeError:
                                continue
                            x_groq = chunk.get("x_groq") or {}
                            usage = chunk.get("usage") or x_groq.get("usage") or {}
                            if usage.get("total_tokens"):
                                tokens_total = int(usage["total_tokens"])
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            delta = (choices[0].get("delta") or {}).get("content")
                            if delta:
                                yield (delta, 0)
                        yield ("", tokens_total)
                        return
                except httpx.TransportError as exc:
                    logger.warning(
                        "Groq stream transport error on %s (attempt %s): %s",
                        model,
                        attempt + 1,
                        exc,
                    )
                    await _reset_shared_client_if_pool(self._http)
                    if attempt == 0:
                        await asyncio.sleep(0.35)
                        continue
                    break
                except httpx.HTTPError as exc:
                    logger.warning("Groq stream network error on %s: %s", model, exc)
                    break

        if saw_rate_limit and last_status == 429:
            raise AppError(
                "assistant_rate_limited",
                "AI service is momentarily busy due to high usage. Please retry in a few seconds.",
                status_code=429,
            )
        if last_status and last_status >= 500:
            raise AppError(
                "assistant_upstream_error",
                "AI provider returned a temporary server error. Please try again.",
                status_code=502,
            )
        raise AppError(
            "assistant_unavailable",
            "DMH Intelligence stream could not be established.",
            status_code=503,
        )
