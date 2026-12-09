"""HA Enhance Home Assistant custom integration."""

from __future__ import annotations

import inspect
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
    DEFAULT_CONFIG_DIR,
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


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up the HA Enhance integration, HTTP views, and optional sidebar shortcut."""
    domain_cfg: dict[str, Any] = dict(config.get(DOMAIN) or {})
    config_dir = Path(str(domain_cfg.get(CONF_CONFIG_DIR, DEFAULT_CONFIG_DIR)))
    sidebar_title = str(domain_cfg.get(CONF_SIDEBAR_TITLE, DEFAULT_SIDEBAR_TITLE))
    sidebar_icon = str(domain_cfg.get(CONF_SIDEBAR_ICON, DEFAULT_SIDEBAR_ICON))
    show_in_sidebar = bool(domain_cfg.get(CONF_SHOW_IN_SIDEBAR, True))

    hass.data[DOMAIN] = {
        CONF_CONFIG_DIR: config_dir,
        CONF_SIDEBAR_TITLE: sidebar_title,
        CONF_SIDEBAR_ICON: sidebar_icon,
        CONF_SHOW_IN_SIDEBAR: show_in_sidebar,
        "www_dir": Path(__file__).resolve().parent / "www",
    }

    hass.http.register_view(HaEnhanceRedirectView())
    hass.http.register_view(HaEnhanceEntrypointView())
    hass.http.register_view(HaEnhanceConfigView())
    hass.http.register_view(HaEnhanceSignPathsView())
    hass.http.register_view(HaEnhanceAssetView())

    if show_in_sidebar:
        await panel_custom.async_register_panel(
            hass,
            frontend_url_path=SIDEBAR_URL_PATH,
            webcomponent_name=SIDEBAR_WEBCOMPONENT_NAME,
            sidebar_title=sidebar_title,
            sidebar_icon=sidebar_icon,
            module_url=SIDEBAR_MODULE_URL,
            embed_iframe=False,
            require_admin=False,
        )

    return True


async def async_unload_integration(hass: HomeAssistant) -> bool:
    """Cleanly unregister the sidebar launcher panel and integration state."""
    result = frontend.async_remove_panel(
        hass,
        SIDEBAR_URL_PATH,
        warn_if_unknown=False,
    )
    if inspect.isawaitable(result):
        await result
    hass.data.pop(DOMAIN, None)
    return True
