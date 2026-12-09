"""Faithful Home Assistant 2026.12.x HTTP/Auth/Panel test harness.

This module lives strictly inside ``backend/tests/`` and injects lightweight
``homeassistant.*`` stubs into ``sys.modules`` so production code under
``custom_components/ha_enhance/`` remains 100% pure Home Assistant code.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
import functools
import inspect
import secrets
import sys
import time
import types
from typing import Any, Callable

from aiohttp import web
import jwt
import yarl

SIGN_QUERY_PARAM = "authSig"
KEY_HASS: web.AppKey[HomeAssistant] = web.AppKey("hass")
KEY_AUTHENTICATED: web.RequestKey[bool] = web.RequestKey("ha_authenticated", bool)
KEY_HASS_REFRESH_TOKEN_ID: web.RequestKey[str] = web.RequestKey("hass_refresh_token_id", str)


@dataclass
class FakeRefreshToken:
    """Simulated Home Assistant refresh token used for Bearer and authSig auth."""

    id: str
    jwt_key: str = field(default_factory=lambda: secrets.token_hex(32))
    active: bool = True


class FakeAuthManager:
    """Minimal auth manager supporting refresh tokens and Bearer lookup."""

    def __init__(self) -> None:
        self._refresh_tokens: dict[str, FakeRefreshToken] = {}
        self._bearer_tokens: dict[str, str] = {}

    def issue_token(self, token: str, refresh_token_id: str | None = None) -> FakeRefreshToken:
        rt_id = refresh_token_id or secrets.token_hex(8)
        rt = FakeRefreshToken(id=rt_id)
        self._refresh_tokens[rt_id] = rt
        self._bearer_tokens[token] = rt_id
        return rt

    def revoke_refresh_token(self, refresh_token_id: str) -> None:
        rt = self._refresh_tokens.get(refresh_token_id)
        if rt is not None:
            rt.active = False

    def get_refresh_token(self, refresh_token_id: str) -> FakeRefreshToken | None:
        rt = self._refresh_tokens.get(refresh_token_id)
        if rt is not None and rt.active:
            return rt
        return None

    def resolve_bearer(self, bearer_token: str) -> FakeRefreshToken | None:
        rt_id = self._bearer_tokens.get(bearer_token)
        if rt_id is None:
            return None
        return self.get_refresh_token(rt_id)


class FakeHTTP:
    """Simulated ``hass.http`` registering ``HomeAssistantView`` instances."""

    def __init__(self, hass: HomeAssistant, app: web.Application) -> None:
        self._hass = hass
        self._app = app

    def register_view(self, view: HomeAssistantView) -> None:
        view.register(self._hass, self._app, self._app.router)


class HomeAssistant:
    """Minimal Home Assistant core stub for HTTP-boundary integration tests."""

    def __init__(self, now_fn: Callable[[], float] | None = None) -> None:
        self.data: dict[str, Any] = {}
        self.auth = FakeAuthManager()
        self.now_fn: Callable[[], float] = now_fn or time.time
        self.registered_panels: dict[str, dict[str, Any]] = {}
        self.removed_panels: list[tuple[str, bool]] = []
        self.app = web.Application(middlewares=[_auth_middleware])
        self.app[KEY_HASS] = self
        self.http = FakeHTTP(self, self.app)

    async def async_add_executor_job(self, target: Callable[..., Any], *args: Any) -> Any:
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, functools.partial(target, *args))


class HomeAssistantView:
    """Faithful subset of ``homeassistant.components.http.HomeAssistantView``."""

    url: str | None = None
    extra_urls: list[str] = []
    name: str | None = None
    requires_auth: bool = True
    cors_allowed: bool = False

    def register(self, hass: HomeAssistant, app: web.Application, router: web.UrlDispatcher) -> None:
        assert self.url is not None, "View must define url"
        urls = [self.url, *self.extra_urls]
        for method in ("get", "post", "put", "delete", "head", "options", "patch"):
            handler = getattr(self, method, None)
            if handler is None or not callable(handler):
                continue
            wrapped = _request_handler_factory(self, handler)
            for idx, route_url in enumerate(urls):
                route_name = self.name if idx == 0 else None
                router.add_route(method.upper(), route_url, wrapped, name=route_name)


def _request_handler_factory(
    view: HomeAssistantView,
    handler: Callable[[web.Request], Any],
) -> Callable[[web.Request], Any]:
    async def handle(request: web.Request) -> web.StreamResponse:
        if view.requires_auth and not request.get(KEY_AUTHENTICATED, False):
            return web.Response(status=401, text="401: Unauthorized")
        result = handler(request)
        if inspect.isawaitable(result):
            return await result
        return result

    return handle


def async_sign_path(
    hass: HomeAssistant,
    path: str,
    expiration: timedelta,
    *,
    refresh_token_id: str | None = None,
    use_content_user: bool = False,
) -> str:
    """Replicate HA 2026.12.1 ``homeassistant.components.http.auth.async_sign_path``."""
    if refresh_token_id is None:
        raise ValueError("refresh_token_id is required when use_content_user is disabled")
    refresh_token = hass.auth.get_refresh_token(refresh_token_id)
    if refresh_token is None:
        raise ValueError("Invalid or inactive refresh_token_id")

    url = yarl.URL(path)
    params = [[key, val] for key, val in url.query.items()]
    now = int(hass.now_fn())
    exp = now + int(expiration.total_seconds())
    claims = {
        "iss": refresh_token.id,
        "path": url.path,
        "params": params,
        "iat": now,
        "exp": exp,
    }
    signature = jwt.encode(claims, refresh_token.jwt_key, algorithm="HS256")
    signed_query = [*url.query.items(), (SIGN_QUERY_PARAM, signature)]
    return str(url.with_query(signed_query))


@web.middleware
async def _auth_middleware(
    request: web.Request,
    handler: Callable[[web.Request], Any],
) -> web.StreamResponse:
    request[KEY_AUTHENTICATED] = False
    hass: HomeAssistant = request.app[KEY_HASS]

    auth_header = request.headers.get("Authorization")
    if auth_header and auth_header.startswith("Bearer "):
        token = auth_header[len("Bearer ") :].strip()
        rt = hass.auth.resolve_bearer(token)
        if rt is not None:
            request[KEY_AUTHENTICATED] = True
            request[KEY_HASS_REFRESH_TOKEN_ID] = rt.id
    elif request.method in ("GET", "HEAD") and SIGN_QUERY_PARAM in request.query:
        _authenticate_signed_path(request, hass)

    return await handler(request)


def _authenticate_signed_path(request: web.Request, hass: HomeAssistant) -> None:
    sig = request.query.get(SIGN_QUERY_PARAM, "")
    try:
        unverified = jwt.decode(sig, options={"verify_signature": False})
    except jwt.InvalidTokenError:
        return

    iss = unverified.get("iss")
    if not isinstance(iss, str):
        return
    rt = hass.auth.get_refresh_token(iss)
    if rt is None:
        return

    try:
        claims = jwt.decode(
            sig,
            rt.jwt_key,
            algorithms=["HS256"],
            options={"verify_exp": False},
        )
    except jwt.InvalidTokenError:
        return

    exp = claims.get("exp")
    if not isinstance(exp, (int, float)) or exp <= hass.now_fn():
        return
    if claims.get("path") != request.path:
        return

    expected_params = [[k, v] for k, v in request.query.items() if k != SIGN_QUERY_PARAM]
    if claims.get("params") != expected_params:
        return

    request[KEY_AUTHENTICATED] = True
    request[KEY_HASS_REFRESH_TOKEN_ID] = rt.id


async def async_register_panel(
    hass: HomeAssistant,
    frontend_url_path: str,
    webcomponent_name: str,
    *,
    sidebar_title: str | None = None,
    sidebar_icon: str | None = None,
    module_url: str | None = None,
    embed_iframe: bool = False,
    require_admin: bool = False,
    **extra: Any,
) -> None:
    """Capture panel_custom.async_register_panel arguments for assertions."""
    hass.registered_panels[frontend_url_path] = {
        "frontend_url_path": frontend_url_path,
        "webcomponent_name": webcomponent_name,
        "sidebar_title": sidebar_title,
        "sidebar_icon": sidebar_icon,
        "module_url": module_url,
        "embed_iframe": embed_iframe,
        "require_admin": require_admin,
        **extra,
    }


def async_remove_panel(
    hass: HomeAssistant,
    frontend_url_path: str,
    *,
    warn_if_unknown: bool = True,
) -> None:
    """Capture frontend.async_remove_panel calls (synchronous @callback in HA Core)."""
    hass.removed_panels.append((frontend_url_path, warn_if_unknown))
    hass.registered_panels.pop(frontend_url_path, None)


def install_fake_homeassistant() -> None:
    """Install fake ``homeassistant.*`` modules into ``sys.modules``."""
    ha_mod = types.ModuleType("homeassistant")
    core_mod = types.ModuleType("homeassistant.core")
    helpers_mod = types.ModuleType("homeassistant.helpers")
    typing_mod = types.ModuleType("homeassistant.helpers.typing")
    components_mod = types.ModuleType("homeassistant.components")
    http_mod = types.ModuleType("homeassistant.components.http")
    http_const_mod = types.ModuleType("homeassistant.components.http.const")
    http_auth_mod = types.ModuleType("homeassistant.components.http.auth")
    panel_custom_mod = types.ModuleType("homeassistant.components.panel_custom")
    frontend_mod = types.ModuleType("homeassistant.components.frontend")

    core_mod.HomeAssistant = HomeAssistant
    typing_mod.ConfigType = dict[str, Any]

    http_const_mod.KEY_HASS = KEY_HASS
    http_const_mod.KEY_AUTHENTICATED = KEY_AUTHENTICATED
    http_const_mod.KEY_HASS_REFRESH_TOKEN_ID = KEY_HASS_REFRESH_TOKEN_ID

    http_mod.HomeAssistantView = HomeAssistantView
    http_mod.KEY_HASS = KEY_HASS
    http_mod.KEY_AUTHENTICATED = KEY_AUTHENTICATED
    http_mod.KEY_HASS_REFRESH_TOKEN_ID = KEY_HASS_REFRESH_TOKEN_ID

    http_auth_mod.SIGN_QUERY_PARAM = SIGN_QUERY_PARAM
    http_auth_mod.async_sign_path = async_sign_path

    panel_custom_mod.async_register_panel = async_register_panel
    frontend_mod.async_remove_panel = async_remove_panel

    ha_mod.core = core_mod
    ha_mod.helpers = helpers_mod
    helpers_mod.typing = typing_mod
    ha_mod.components = components_mod
    components_mod.http = http_mod
    components_mod.panel_custom = panel_custom_mod
    components_mod.frontend = frontend_mod
    http_mod.const = http_const_mod
    http_mod.auth = http_auth_mod

    modules = {
        "homeassistant": ha_mod,
        "homeassistant.core": core_mod,
        "homeassistant.helpers": helpers_mod,
        "homeassistant.helpers.typing": typing_mod,
        "homeassistant.components": components_mod,
        "homeassistant.components.http": http_mod,
        "homeassistant.components.http.const": http_const_mod,
        "homeassistant.components.http.auth": http_auth_mod,
        "homeassistant.components.panel_custom": panel_custom_mod,
        "homeassistant.components.frontend": frontend_mod,
    }
    sys.modules.update(modules)
