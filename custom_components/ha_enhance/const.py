"""Constants for the HA Enhance custom integration."""

from __future__ import annotations

DOMAIN = "ha_enhance"

ROUTE_REDIRECT = "/ha-enhance"
ROUTE_ENTRYPOINT = "/ha-enhance/"
ROUTE_ENTRYPOINT_ASSET = "/ha-enhance/{asset_path:.+}"
ROUTE_CONFIG = "/api/ha_enhance/config"
ROUTE_SIGN_PATHS = "/api/ha_enhance/sign-paths"
ROUTE_ASSETS_PREFIX = "/api/ha_enhance/assets/"
ROUTE_ASSET = "/api/ha_enhance/assets/{asset_path:.+}"

DEFAULT_CONFIG_DIR = "/config/ha_enhance"
CONF_CONFIG_DIR = "config_dir"
CONF_SIDEBAR_TITLE = "sidebar_title"
CONF_SIDEBAR_ICON = "sidebar_icon"
CONF_SHOW_IN_SIDEBAR = "show_in_sidebar"

SIDEBAR_URL_PATH = "ha-enhance-launcher"
SIDEBAR_WEBCOMPONENT_NAME = "ha-enhance-panel-launcher"
SIDEBAR_MODULE_URL = "/ha-enhance/panel-launcher.js"
DEFAULT_SIDEBAR_TITLE = "HA Enhance"
DEFAULT_SIDEBAR_ICON = "mdi:floor-plan"

MIN_SIGNED_URL_TTL_SECONDS = 1
DEFAULT_SIGNED_URL_TTL_SECONDS = 300
MAX_SIGNED_URL_TTL_SECONDS = 3600
MAX_SIGN_PATHS_BATCH = 100
