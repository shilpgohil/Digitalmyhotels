"""Async httpx client for Groq OpenAI-compatible Chat Completions + SSE streaming."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

from app.core.config import get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)

_SHARED_CLIENT: httpx.AsyncClient | None = None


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
        models_to_try = [settings.groq_model]
        if settings.groq_fallback_model and settings.groq_fallback_model != settings.groq_model:
            models_to_try.append(settings.groq_fallback_model)

        last_err: Exception | None = None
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

            try:
                resp = await self._client().post(url, headers=self._headers(), json=payload)
            except httpx.HTTPError as exc:
                last_err = exc
                logger.warning("Groq network error on %s: %s", model, exc)
                continue

            if resp.status_code == 429:
                logger.warning("Groq 429 rate-limit on %s; trying fallback", model)
                last_err = AppError(
                    "assistant_rate_limited",
                    "AI service is momentarily busy. Please try again in a few seconds.",
                    status_code=429,
                )
                continue

            if resp.status_code >= 400:
                logger.warning("Groq HTTP %s on %s: %s", resp.status_code, model, resp.text[:300])
                last_err = AppError(
                    "assistant_upstream_error",
                    "Could not reach DMH Intelligence right now. Please try again.",
                    status_code=502,
                )
                continue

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
        max_tokens: int = 1400,
        is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    ) -> AsyncIterator[tuple[str, int]]:
        """Yield `(text_delta, total_tokens_if_final)` from Groq SSE stream."""
        settings = get_settings()
        url = f"{settings.groq_base_url.rstrip('/')}/chat/completions"
        models_to_try = [settings.groq_model]
        if settings.groq_fallback_model and settings.groq_fallback_model != settings.groq_model:
            models_to_try.append(settings.groq_fallback_model)

        for model in models_to_try:
            payload: dict[str, Any] = {
                "model": model,
                "messages": messages,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "stream": True,
            }
            try:
                async with self._client().stream(
                    "POST", url, headers=self._headers(), json=payload
                ) as resp:
                    if resp.status_code == 429:
                        logger.warning("Groq stream 429 on %s; trying fallback", model)
                        continue
                    if resp.status_code >= 400:
                        raw = await resp.aread()
                        logger.warning(
                            "Groq stream %s on %s: %s", resp.status_code, model, raw[:300]
                        )
                        continue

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
            except httpx.HTTPError as exc:
                logger.warning("Groq stream network error on %s: %s", model, exc)
                continue

        raise AppError(
            "assistant_unavailable",
            "DMH Intelligence stream could not be established.",
            status_code=503,
        )
