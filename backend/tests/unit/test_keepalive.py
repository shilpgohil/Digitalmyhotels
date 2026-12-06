"""Tests for keepalive.self_ping_loop URL resolution."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.core.config import Settings
from app.services.keepalive import self_ping_loop


@pytest.mark.asyncio
async def test_self_ping_noop_in_production_off_render(monkeypatch: pytest.MonkeyPatch) -> None:
    """Off-Render VPS production servers (e.g. Hostinger) must not silently ping Render."""
    monkeypatch.delenv("RENDER", raising=False)
    monkeypatch.delenv("RENDER_EXTERNAL_URL", raising=False)
    monkeypatch.delenv("BACKEND_PUBLIC_URL", raising=False)

    prod_settings = Settings(app_env="production", secret_key="k", upi_encryption_key="u")
    with (
        patch("app.core.config.get_settings", return_value=prod_settings),
        patch("asyncio.sleep") as mock_sleep,
    ):
        await self_ping_loop()
        mock_sleep.assert_not_called()


@pytest.mark.asyncio
async def test_self_ping_enabled_with_explicit_backend_public_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Explicit BACKEND_PUBLIC_URL enables keep-alive pinging against that host."""
    monkeypatch.delenv("RENDER", raising=False)
    monkeypatch.delenv("RENDER_EXTERNAL_URL", raising=False)
    monkeypatch.setenv("BACKEND_PUBLIC_URL", "https://admin.digitalmyhotels.com/")

    class _StopLoop(BaseException):
        pass

    prod_settings = Settings(app_env="production", secret_key="k", upi_encryption_key="u")
    with (
        patch("app.core.config.get_settings", return_value=prod_settings),
        patch("asyncio.sleep", side_effect=_StopLoop()),
    ):
        with pytest.raises(_StopLoop):
            await self_ping_loop()
