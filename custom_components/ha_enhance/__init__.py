"""HA Enhance Home Assistant custom integration."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from homeassistant.components import frontend, panel_custom
from homeassistant.core import HomeAssistant
from homeassistant.helpers.typing import ConfigType

from .const import (
    CONF_CONFIG_DIR,
    CONF_SHOW_IN_SIDEBAR,
    CONF_SIDEBAR_ICON,
    CONF_SIDEBAR_TITLE,
    DEFAULT_EXTERNAL_DIR_NAME,
    DEFAULT_SIDEBAR_ICON,
    DEFAULT_SIDEBAR_TITLE,
    DOMAIN,
    SIDEBAR_MODULE_URL,
    SIDEBAR_URL_PATH,
    SIDEBAR_WEBCOMPONENT_NAME,
)
from .views import (
    HaEnhanceAssetView,
    HaEnhanceConfigView,
    HaEnhanceEntrypointView,
    HaEnhanceRedirectView,
    HaEnhanceSignPathsView,
)

_LOGGER = logging.getLogger(__name__)
WWW_DIR = Path(__file__).resolve().parent / "www"


def _parse_integration_config(
    hass: HomeAssistant,
    raw_config: Any,
) -> dict[str, Any] | None:
    if raw_config is None:
        domain_cfg: dict[str, Any] = {}
    elif isinstance(raw_config, dict):
        domain_cfg = raw_config
    else:
        _LOGGER.error("Invalid %s configuration: expected mapping", DOMAIN)
        return None

    show_in_sidebar = domain_cfg.get(CONF_SHOW_IN_SIDEBAR, True)
    if not isinstance(show_in_sidebar, bool):
        _LOGGER.error("Invalid %s.%s: expected boolean", DOMAIN, CONF_SHOW_IN_SIDEBAR)
        return None

    sidebar_title = domain_cfg.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE)
    if not isinstance(sidebar_title, str) or not sidebar_title.strip():
        _LOGGER.error("Invalid %s.%s: expected non-empty string", DOMAIN, CONF_SIDEBAR_TITLE)
        return None

    sidebar_icon = domain_cfg.get(CONF_SIDEBAR_ICON, DEFAULT_SIDEBAR_ICON)
    if not isinstance(sidebar_icon, str) or not sidebar_icon.strip():
        _LOGGER.error("Invalid %s.%s: expected non-empty string", DOMAIN, CONF_SIDEBAR_ICON)
        return None

    raw_dir = domain_cfg.get(CONF_CONFIG_DIR)
    if raw_dir is None:
        config_dir = Path(hass.config.path(DEFAULT_EXTERNAL_DIR_NAME))
    elif not isinstance(raw_dir, (str, Path)) or not str(raw_dir).strip():
        _LOGGER.error("Invalid %s.%s: expected non-empty path string", DOMAIN, CONF_CONFIG_DIR)
        return None
    else:
        candidate = Path(str(raw_dir))
        config_dir = candidate if candidate.is_absolute() else Path(hass.config.path(str(candidate)))

    return {
        CONF_CONFIG_DIR: config_dir,
        CONF_SIDEBAR_TITLE: sidebar_title,
        CONF_SIDEBAR_ICON: sidebar_icon,
        CONF_SHOW_IN_SIDEBAR: show_in_sidebar,
        "www_dir": WWW_DIR,
    }


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up the HA Enhance integration, HTTP views, and optional sidebar shortcut."""
    parsed = _parse_integration_config(hass, config.get(DOMAIN))
    if parsed is None:
        return False

    hass.data[DOMAIN] = parsed

    hass.http.register_view(HaEnhanceRedirectView())
    hass.http.register_view(HaEnhanceEntrypointView())
    hass.http.register_view(HaEnhanceConfigView())
    hass.http.register_view(HaEnhanceSignPathsView())
    hass.http.register_view(HaEnhanceAssetView())

    if parsed[CONF_SHOW_IN_SIDEBAR]:
        await panel_custom.async_register_panel(
            hass,
            frontend_url_path=SIDEBAR_URL_PATH,
            webcomponent_name=SIDEBAR_WEBCOMPONENT_NAME,
            sidebar_title=parsed[CONF_SIDEBAR_TITLE],
            sidebar_icon=parsed[CONF_SIDEBAR_ICON],
            module_url=SIDEBAR_MODULE_URL,
            embed_iframe=False,
            require_admin=False,
        )

    return True


async def async_unload_integration(hass: HomeAssistant) -> bool:
    """Cleanly unregister the sidebar launcher panel and integration state."""
    frontend.async_remove_panel(
        hass,
        SIDEBAR_URL_PATH,
        warn_if_unknown=False,
    )
    hass.data.pop(DOMAIN, None)
    return True
