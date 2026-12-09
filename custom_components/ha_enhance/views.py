"""HTTP views for the HA Enhance custom integration."""

from __future__ import annotations

from datetime import timedelta
import functools
import inspect
import json
from pathlib import Path
from typing import Any

from aiohttp import web
from homeassistant.components.http import (
    KEY_HASS,
    KEY_HASS_REFRESH_TOKEN_ID,
    HomeAssistantView,
)
from homeassistant.components.http.auth import async_sign_path

from .config_store import ConfigLoadError, load_external_config
from .const import (
    CONF_CONFIG_DIR,
    DEFAULT_SIGNED_URL_TTL_SECONDS,
    DOMAIN,
    MAX_SIGN_PATHS_BATCH,
    MAX_SIGNED_URL_TTL_SECONDS,
    MIN_SIGNED_URL_TTL_SECONDS,
    ROUTE_ASSET,
    ROUTE_ASSETS_PREFIX,
    ROUTE_CONFIG,
    ROUTE_ENTRYPOINT,
    ROUTE_ENTRYPOINT_ASSET,
    ROUTE_REDIRECT,
    ROUTE_SIGN_PATHS,
)
from .path_guard import (
    AssetNotFoundError,
    ExternalRootMissingError,
    PathTraversalError,
    resolve_safe_file,
    validate_safe_containment,
)


def _json_error(
    status: int,
    code: str,
    message: str,
    detail: str | None = None,
    *,
    headers: dict[str, str] | None = None,
) -> web.Response:
    error_body: dict[str, Any] = {"code": code, "message": message}
    if detail:
        error_body["detail"] = detail
    return web.json_response({"error": error_body}, status=status, headers=headers)


class HaEnhanceRedirectView(HomeAssistantView):
    """Redirect bare /ha-enhance requests to the standalone /ha-enhance/ entrypoint."""

    url = ROUTE_REDIRECT
    name = "ha_enhance:redirect"
    requires_auth = False

    async def get(self, request: web.Request) -> web.StreamResponse:
        return web.Response(status=302, headers={"Location": ROUTE_ENTRYPOINT})


class HaEnhanceEntrypointView(HomeAssistantView):
    """Serve the standalone web entrypoint and static bundle assets under /ha-enhance/."""

    url = ROUTE_ENTRYPOINT
    extra_urls = [ROUTE_ENTRYPOINT_ASSET]
    name = "ha_enhance:entrypoint"
    requires_auth = False

    async def get(self, request: web.Request) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        www_dir: Path = hass.data[DOMAIN]["www_dir"]
        asset_path = request.match_info.get("asset_path")

        if asset_path is None:
            target_rel = "index.html"
            raw_path = None
        else:
            target_rel = asset_path
            raw_path = request.raw_path

        try:
            resolved = await hass.async_add_executor_job(
                functools.partial(
                    resolve_safe_file,
                    www_dir,
                    target_rel,
                    raw_request_path=raw_path,
                    route_prefix=ROUTE_ENTRYPOINT if raw_path is not None else None,
                )
            )
        except PathTraversalError as err:
            return _json_error(403, "path_forbidden", "Invalid entrypoint asset path", str(err))
        except (ExternalRootMissingError, AssetNotFoundError) as err:
            return _json_error(404, "asset_not_found", "Entrypoint asset not found", str(err))

        return web.FileResponse(
            resolved,
            headers={
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
            },
        )


def _etag_matches(if_none_match: str | None, current_etag: str) -> bool:
    if not if_none_match:
        return False
    for raw_tag in if_none_match.split(","):
        candidate = raw_tag.strip()
        if candidate == "*" or candidate == current_etag:
            return True
    return False


class HaEnhanceConfigView(HomeAssistantView):
    """Serve parsed external configuration with no-cache ETag revalidation."""

    url = ROUTE_CONFIG
    name = "ha_enhance:config"
    requires_auth = True

    async def get(self, request: web.Request) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        config_dir: Path = hass.data[DOMAIN][CONF_CONFIG_DIR]

        try:
            loaded = await hass.async_add_executor_job(load_external_config, config_dir)
        except ConfigLoadError as err:
            return _json_error(
                err.status,
                err.code,
                err.message,
                err.detail,
                headers={"Cache-Control": "no-cache"},
            )

        headers = {
            "Cache-Control": "no-cache",
            "ETag": loaded.etag,
        }
        if _etag_matches(request.headers.get("If-None-Match"), loaded.etag):
            return web.Response(status=304, headers=headers)

        return web.Response(
            text=loaded.json_text,
            content_type="application/json",
            headers=headers,
        )


def _parse_sign_request(payload: Any) -> tuple[list[str], int]:
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object")

    paths = payload.get("paths")
    if not isinstance(paths, list) or len(paths) > MAX_SIGN_PATHS_BATCH:
        raise ValueError("'paths' must be a list within batch limits")
    if any(not isinstance(item, str) for item in paths):
        raise ValueError("All entries in 'paths' must be strings")

    expires_in = payload.get("expires_in", DEFAULT_SIGNED_URL_TTL_SECONDS)
    if (
        isinstance(expires_in, bool)
        or not isinstance(expires_in, int)
        or not (MIN_SIGNED_URL_TTL_SECONDS <= expires_in <= MAX_SIGNED_URL_TTL_SECONDS)
    ):
        raise ValueError(
            f"'expires_in' must be an integer between {MIN_SIGNED_URL_TTL_SECONDS} and {MAX_SIGNED_URL_TTL_SECONDS}"
        )
    return paths, expires_in


def _validate_paths_for_signing(config_dir: Path, paths: list[str]) -> None:
    for rel_path in paths:
        validate_safe_containment(config_dir, rel_path)


class HaEnhanceSignPathsView(HomeAssistantView):
    """Issue native Home Assistant signed URLs for validated external asset paths."""

    url = ROUTE_SIGN_PATHS
    name = "ha_enhance:sign_paths"
    requires_auth = True

    async def post(self, request: web.Request) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        config_dir: Path = hass.data[DOMAIN][CONF_CONFIG_DIR]

        try:
            raw_body = await request.text()
            payload = json.loads(raw_body)
            paths, expires_in = _parse_sign_request(payload)
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as err:
            return _json_error(
                400,
                "invalid_request",
                "Invalid sign-paths payload",
                str(err),
                headers={"Cache-Control": "no-store"},
            )

        try:
            await hass.async_add_executor_job(_validate_paths_for_signing, config_dir, paths)
        except PathTraversalError as err:
            return _json_error(
                403,
                "path_forbidden",
                "Requested asset path is forbidden",
                str(err),
                headers={"Cache-Control": "no-store"},
            )

        refresh_token_id = request.get(KEY_HASS_REFRESH_TOKEN_ID)
        expiration = timedelta(seconds=expires_in)
        signed_paths: dict[str, str] = {}
        for rel_path in paths:
            signed = async_sign_path(
                hass,
                f"{ROUTE_ASSETS_PREFIX}{rel_path}",
                expiration,
                refresh_token_id=refresh_token_id,
            )
            if inspect.isawaitable(signed):
                signed = await signed
            signed_paths[rel_path] = signed

        return web.json_response(
            {"signed_paths": signed_paths, "expires_in": expires_in},
            headers={"Cache-Control": "no-store"},
        )


class HaEnhanceAssetView(HomeAssistantView):
    """Serve external floorplan assets authenticated via Bearer token or HA authSig."""

    url = ROUTE_ASSET
    name = "ha_enhance:asset"
    requires_auth = True

    async def get(self, request: web.Request) -> web.StreamResponse:
        hass = request.app[KEY_HASS]
        config_dir: Path = hass.data[DOMAIN][CONF_CONFIG_DIR]
        asset_path = request.match_info.get("asset_path", "")

        try:
            resolved = await hass.async_add_executor_job(
                functools.partial(
                    resolve_safe_file,
                    config_dir,
                    asset_path,
                    raw_request_path=request.raw_path,
                    route_prefix=ROUTE_ASSETS_PREFIX,
                )
            )
        except PathTraversalError as err:
            return _json_error(403, "path_forbidden", "Invalid asset path", str(err))
        except ExternalRootMissingError as err:
            return _json_error(404, "config_dir_missing", "External directory missing", str(err))
        except AssetNotFoundError as err:
            return _json_error(404, "asset_not_found", "Asset not found", str(err))

        return web.FileResponse(
            resolved,
            headers={
                "Cache-Control": "private, max-age=300",
                "X-Content-Type-Options": "nosniff",
            },
        )
