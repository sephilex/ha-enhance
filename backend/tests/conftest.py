"""Pytest configuration and shared fixtures for HA Enhance backend HTTP tests."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from aiohttp.test_utils import TestClient
import pytest
import pytest_asyncio

from ha_harness import HomeAssistant, install_fake_homeassistant

install_fake_homeassistant()

TEST_AUTH_TOKEN = "test-access-token"


@pytest.fixture
def auth_headers() -> dict[str, str]:
    """Return Bearer authorization headers for authenticated test requests."""
    return {"Authorization": f"Bearer {TEST_AUTH_TOKEN}"}


@pytest.fixture
def fake_clock() -> list[float]:
    """Mutable epoch timestamp shared with HomeAssistant test instances."""
    return [1_700_000_000.0]


@pytest_asyncio.fixture
async def make_ha_client(aiohttp_client: Any, fake_clock: list[float]) -> Any:
    """Create and tear down an authenticated HA test client for an external dir."""
    created: list[tuple[HomeAssistant, TestClient]] = []

    async def _factory(
        external_dir: Path | str | None,
        *,
        extra_config: dict[str, Any] | None = None,
        ha_config_dir: Path | None = None,
        expect_setup: bool = True,
    ) -> tuple[HomeAssistant, TestClient]:
        from custom_components.ha_enhance import async_setup

        hass = HomeAssistant(
            now_fn=lambda: fake_clock[0],
            config_dir=ha_config_dir or "/config",
        )
        hass.auth.issue_token(TEST_AUTH_TOKEN, refresh_token_id="rt-test-user")

        ha_enhance_cfg: dict[str, Any] = {}
        if external_dir is not None:
            ha_enhance_cfg["config_dir"] = str(external_dir)
        if extra_config:
            ha_enhance_cfg.update(extra_config)

        ok = await async_setup(hass, {"ha_enhance": ha_enhance_cfg})
        assert ok is expect_setup

        client = await aiohttp_client(hass.app)
        created.append((hass, client))
        return hass, client

    yield _factory

    for hass, _client in created:
        from custom_components.ha_enhance import async_unload_integration

        await async_unload_integration(hass)
