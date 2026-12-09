"""HTTP-boundary tests for HA Enhance custom integration."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import yarl

from conftest import AUTH_TOKEN

pytestmark = pytest.mark.asyncio

AUTH_HEADERS = {"Authorization": f"Bearer {AUTH_TOKEN}"}


async def test_slice1_entrypoint_redirect_launcher_and_sidebar(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 1: /ha-enhance redirect, standalone entrypoint, launcher JS, and sidebar."""
    from custom_components.ha_enhance import async_unload_integration

    hass, client = await make_ha_client(tmp_path)

    # Sidebar panel registered without colliding with /ha-enhance/
    assert "ha-enhance-launcher" in hass.registered_panels
    panel = hass.registered_panels["ha-enhance-launcher"]
    assert panel["webcomponent_name"] == "ha-enhance-panel-launcher"
    assert panel["module_url"] == "/ha-enhance/panel-launcher.js"
    assert panel["sidebar_title"] == "HA Enhance"
    assert panel["sidebar_icon"] == "mdi:floor-plan"
    assert panel["embed_iframe"] is False
    assert panel["require_admin"] is False

    # /ha-enhance -> 302 /ha-enhance/
    redirect_resp = await client.get("/ha-enhance", allow_redirects=False)
    assert redirect_resp.status == 302
    assert redirect_resp.headers["Location"] == "/ha-enhance/"

    # /ha-enhance/ -> standalone HTML with Cache-Control: no-cache
    index_resp = await client.get("/ha-enhance/")
    assert index_resp.status == 200
    assert index_resp.headers["Cache-Control"] == "no-cache"
    assert "text/html" in index_resp.headers["Content-Type"]
    html = await index_resp.text()
    assert "HA Enhance" in html

    # /ha-enhance/panel-launcher.js -> ES module with redirect & accessible fallback link
    launcher_resp = await client.get("/ha-enhance/panel-launcher.js")
    assert launcher_resp.status == 200
    assert launcher_resp.headers["Cache-Control"] == "no-cache"
    js_body = await launcher_resp.text()
    assert "ha-enhance-panel-launcher" in js_body
    assert 'window.location.replace("/ha-enhance/")' in js_body
    assert 'href="/ha-enhance/"' in js_body
    assert "Open HA Enhance" in js_body

    # Traversal inside /ha-enhance/ rejected with 403; safe missing file -> 404
    traversal_url = yarl.URL(
        f"http://{client.host}:{client.port}/ha-enhance/%2e%2e/manifest.json",
        encoded=True,
    )
    async with client.session.get(traversal_url) as traversal_resp:
        assert traversal_resp.status == 403

    missing_resp = await client.get("/ha-enhance/nonexistent.js")
    assert missing_resp.status == 404

    # Clean unload removes the sidebar panel with warn_if_unknown=False
    await async_unload_integration(hass)
    assert ("ha-enhance-launcher", False) in hass.removed_panels
    assert "ha-enhance-launcher" not in hass.registered_panels


async def test_slice1_sidebar_can_be_disabled(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 1: show_in_sidebar=False omits sidebar panel registration."""
    hass, _client = await make_ha_client(
        tmp_path,
        extra_config={"show_in_sidebar": False},
    )
    assert hass.registered_panels == {}


async def test_slice2_config_auth_yaml_hot_reload_and_etag(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 2: /api/ha_enhance/config requires auth, converts YAML, and hot-reloads with ETag."""
    config_file = tmp_path / "config.yaml"
    config_file.write_text(
        "version: 1\n"
        "floors:\n"
        "  - id: floor_a\n"
        "    name: Floor A\n"
        "    image: floor-a.png\n"
        "    devices:\n"
        "      - entity_id: light.demo_lamp_1\n",
        encoding="utf-8",
    )

    _hass, client = await make_ha_client(tmp_path)

    # Unauthenticated request rejected
    unauth = await client.get("/api/ha_enhance/config")
    assert unauth.status == 401

    # Initial authenticated load
    resp1 = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp1.status == 200
    assert resp1.headers["Cache-Control"] == "no-cache"
    etag1 = resp1.headers["ETag"]
    assert etag1.startswith('"') and etag1.endswith('"')
    payload1 = await resp1.json()
    assert payload1 == {
        "version": 1,
        "floors": [
            {
                "id": "floor_a",
                "name": "Floor A",
                "image": "floor-a.png",
                "devices": [{"entity_id": "light.demo_lamp_1"}],
            }
        ],
    }

    # Matching If-None-Match -> 304 Not Modified
    not_mod = await client.get(
        "/api/ha_enhance/config",
        headers={**AUTH_HEADERS, "If-None-Match": etag1},
    )
    assert not_mod.status == 304
    assert not_mod.headers["ETag"] == etag1
    assert not_mod.headers["Cache-Control"] == "no-cache"

    # Live edit on disk -> immediate fresh JSON & new ETag without restarting HA
    config_file.write_text(
        "version: 2\n"
        "floors:\n"
        "  - id: floor_b\n"
        "    name: Floor B\n"
        "    image: floor-b.png\n",
        encoding="utf-8",
    )

    resp2 = await client.get(
        "/api/ha_enhance/config",
        headers={**AUTH_HEADERS, "If-None-Match": etag1},
    )
    assert resp2.status == 200
    assert resp2.headers["Cache-Control"] == "no-cache"
    etag2 = resp2.headers["ETag"]
    assert etag2 != etag1
    payload2 = await resp2.json()
    assert payload2["version"] == 2
    assert payload2["floors"][0]["id"] == "floor_b"

    not_mod2 = await client.get(
        "/api/ha_enhance/config",
        headers={**AUTH_HEADERS, "If-None-Match": etag2},
    )
    assert not_mod2.status == 304


async def test_slice2_config_yml_and_json_fallback_precedence(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 2: supports config.yml and config.json fallback with config.yaml precedence."""
    (tmp_path / "config.json").write_text(
        json.dumps({"source": "json", "floors": []}),
        encoding="utf-8",
    )
    _hass, client = await make_ha_client(tmp_path)

    resp_json = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_json.status == 200
    assert (await resp_json.json())["source"] == "json"

    (tmp_path / "config.yml").write_text("source: yml\nfloors: []\n", encoding="utf-8")
    resp_yml = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_yml.status == 200
    assert (await resp_yml.json())["source"] == "yml"

    (tmp_path / "config.yaml").write_text("source: yaml\nfloors: []\n", encoding="utf-8")
    resp_yaml = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_yaml.status == 200
    assert (await resp_yaml.json())["source"] == "yaml"


async def test_slice3_config_actionable_errors_without_500(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 3: missing dir/file, malformed YAML/JSON, non-dict root, and symlink escape."""
    missing_dir = tmp_path / "does-not-exist"
    _hass, missing_client = await make_ha_client(missing_dir)

    resp_missing_dir = await missing_client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_missing_dir.status == 404
    assert resp_missing_dir.headers["Cache-Control"] == "no-cache"
    err_dir = await resp_missing_dir.json()
    assert err_dir["error"]["code"] == "config_dir_missing"
    assert err_dir["error"]["message"]

    # Existing external directory with no config files
    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    _hass2, client = await make_ha_client(ext_dir)

    resp_missing_file = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_missing_file.status == 404
    assert resp_missing_file.headers["Cache-Control"] == "no-cache"
    assert (await resp_missing_file.json())["error"]["code"] == "config_file_missing"

    # Malformed YAML -> 422 config_parse_error
    cfg_yaml = ext_dir / "config.yaml"
    cfg_yaml.write_text("floors:\n  - [broken\n", encoding="utf-8")
    resp_bad_yaml = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_bad_yaml.status == 422
    assert resp_bad_yaml.headers["Cache-Control"] == "no-cache"
    assert (await resp_bad_yaml.json())["error"]["code"] == "config_parse_error"

    # Non-dict YAML (empty file / list) -> 422 config_invalid_format
    cfg_yaml.write_text("- item1\n- item2\n", encoding="utf-8")
    resp_list_yaml = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_list_yaml.status == 422
    assert (await resp_list_yaml.json())["error"]["code"] == "config_invalid_format"

    cfg_yaml.write_text("", encoding="utf-8")
    resp_empty_yaml = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_empty_yaml.status == 422
    assert (await resp_empty_yaml.json())["error"]["code"] == "config_invalid_format"

    # Non-JSON-serializable value (NaN) -> 422 config_invalid_format
    cfg_yaml.write_text("bad_number: .nan\n", encoding="utf-8")
    resp_nan_yaml = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_nan_yaml.status == 422
    assert (await resp_nan_yaml.json())["error"]["code"] == "config_invalid_format"

    # Malformed JSON -> 422 config_parse_error
    cfg_yaml.unlink()
    cfg_json = ext_dir / "config.json"
    cfg_json.write_text("{not-json", encoding="utf-8")
    resp_bad_json = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_bad_json.status == 422
    assert (await resp_bad_json.json())["error"]["code"] == "config_parse_error"
    cfg_json.unlink()

    # Symlinked config.yaml escaping external root -> 403
    outside_secret = tmp_path / "outside.yaml"
    outside_secret.write_text("secret: true\n", encoding="utf-8")
    cfg_yaml.symlink_to(outside_secret)
    resp_symlink = await client.get("/api/ha_enhance/config", headers=AUTH_HEADERS)
    assert resp_symlink.status == 403
    assert (await resp_symlink.json())["error"]["code"] == "config_path_forbidden"


async def test_slice4_signed_asset_delivery_and_auth_checks(
    tmp_path: Path,
    make_ha_client: Any,
    fake_clock: list[float],
) -> None:
    """Slice 4: native authSig path signing and authenticated asset delivery."""
    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    sub_dir = ext_dir / "sub"
    sub_dir.mkdir()
    png_bytes = b"\x89PNG\r\n\x1a\nfake-floor-image"
    svg_bytes = b"<svg xmlns='http://www.w3.org/2000/svg'></svg>"
    spaced_bytes = b"SPACED_FLOOR_BYTES"
    (ext_dir / "floor-a.png").write_bytes(png_bytes)
    (sub_dir / "floor-b.svg").write_bytes(svg_bytes)
    (sub_dir / "floor 1.png").write_bytes(spaced_bytes)

    hass, client = await make_ha_client(ext_dir)

    # Unauthenticated asset GET and sign-paths POST -> 401
    unauth_asset = await client.get("/api/ha_enhance/assets/floor-a.png")
    assert unauth_asset.status == 401

    unauth_sign = await client.post(
        "/api/ha_enhance/sign-paths",
        json={"paths": ["floor-a.png"]},
    )
    assert unauth_sign.status == 401

    # Default expires_in (300s) and path containing space
    default_sign_resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=AUTH_HEADERS,
        json={"paths": ["sub/floor 1.png"]},
    )
    assert default_sign_resp.status == 200
    default_sign_data = await default_sign_resp.json()
    assert default_sign_data["expires_in"] == 300
    signed_spaced = default_sign_data["signed_paths"]["sub/floor 1.png"]
    spaced_img_resp = await client.get(signed_spaced)
    assert spaced_img_resp.status == 200
    assert await spaced_img_resp.read() == spaced_bytes

    # Authenticated POST sign-paths
    sign_resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=AUTH_HEADERS,
        json={"paths": ["floor-a.png", "sub/floor-b.svg"], "expires_in": 60},
    )
    assert sign_resp.status == 200
    assert sign_resp.headers["Cache-Control"] == "no-store"
    sign_data = await sign_resp.json()
    assert sign_data["expires_in"] == 60
    signed_a = sign_data["signed_paths"]["floor-a.png"]
    signed_b = sign_data["signed_paths"]["sub/floor-b.svg"]
    assert signed_a.startswith("/api/ha_enhance/assets/floor-a.png?authSig=")
    assert signed_b.startswith("/api/ha_enhance/assets/sub/floor-b.svg?authSig=")

    # Unauthenticated <img>-style GET using signed URL succeeds
    img_resp_a = await client.get(signed_a)
    assert img_resp_a.status == 200
    assert await img_resp_a.read() == png_bytes
    assert img_resp_a.headers["X-Content-Type-Options"] == "nosniff"
    assert img_resp_a.headers["Cache-Control"] == "private, max-age=300"

    img_resp_b = await client.get(signed_b)
    assert img_resp_b.status == 200
    assert await img_resp_b.read() == svg_bytes

    # Authenticated Bearer GET also works
    bearer_resp = await client.get("/api/ha_enhance/assets/floor-a.png", headers=AUTH_HEADERS)
    assert bearer_resp.status == 200
    assert await bearer_resp.read() == png_bytes

    # Tampered signature -> 401
    tampered = signed_a[:-4] + ("AAAA" if not signed_a.endswith("AAAA") else "BBBB")
    assert (await client.get(tampered)).status == 401

    # Wrong-path signature replay -> 401
    sig_a_token = yarl.URL(signed_a).query["authSig"]
    wrong_path = f"/api/ha_enhance/assets/sub/floor-b.svg?authSig={sig_a_token}"
    assert (await client.get(wrong_path)).status == 401

    # Extra query param -> 401
    assert (await client.get(f"{signed_a}&extra=1")).status == 401

    # Non-GET/HEAD method rejected: asset route -> 405, POST endpoint with authSig -> 401
    from homeassistant.components.http.auth import async_sign_path
    from datetime import timedelta

    assert (await client.post(signed_a)).status == 405
    signed_post_endpoint = async_sign_path(
        hass,
        "/api/ha_enhance/sign-paths",
        timedelta(seconds=60),
        refresh_token_id="rt-test-user",
    )
    assert (await client.post(signed_post_endpoint, json={"paths": ["floor-a.png"]})).status == 401

    # Expired authSig -> 401
    fake_clock[0] += 61
    assert (await client.get(signed_a)).status == 401

    # Revoked refresh token invalidates signed URLs even before exp
    fake_clock[0] -= 50
    assert (await client.get(signed_b)).status == 200
    hass.auth.revoke_refresh_token("rt-test-user")
    assert (await client.get(signed_b)).status == 401


async def test_slice4_sign_paths_invalid_payloads_return_400(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 4: invalid JSON or out-of-bounds TTL payloads return 400."""
    _hass, client = await make_ha_client(tmp_path)

    bad_json = await client.post(
        "/api/ha_enhance/sign-paths",
        headers={**AUTH_HEADERS, "Content-Type": "application/json"},
        data="{bad-json",
    )
    assert bad_json.status == 400

    for payload in [
        ["floor-a.png"],
        {},
        {"paths": "floor-a.png"},
        {"paths": [123]},
        {"paths": ["floor-a.png"], "expires_in": 0},
        {"paths": ["floor-a.png"], "expires_in": -10},
        {"paths": ["floor-a.png"], "expires_in": 3601},
        {"paths": ["floor-a.png"], "expires_in": True},
        {"paths": ["floor-a.png"], "expires_in": "60"},
    ]:
        resp = await client.post(
            "/api/ha_enhance/sign-paths",
            headers=AUTH_HEADERS,
            json=payload,
        )
        assert resp.status == 400, f"Expected 400 for payload {payload!r}, got {resp.status}"


async def test_slice5_path_traversal_and_symlink_matrix(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 5: literal, encoded, backslash, NUL, drive, and symlink escapes all return 403."""
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    (outside_dir / "secret.txt").write_bytes(b"TOP_SECRET")

    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    sub_dir = ext_dir / "sub"
    sub_dir.mkdir()
    (sub_dir / "safe.png").write_bytes(b"SAFE")

    # Symlinks inside external root
    (ext_dir / "file_escape.png").symlink_to(outside_dir / "secret.txt")
    (ext_dir / "dir_escape").symlink_to(outside_dir)
    (ext_dir / "dangling_escape.png").symlink_to(outside_dir / "does-not-exist.png")
    (ext_dir / "relative_dangling.png").symlink_to(Path("../outside/ghost.png"))
    (ext_dir / "dangling_inside.png").symlink_to(ext_dir / "missing-inside.png")
    (ext_dir / "safe_alias.png").symlink_to(sub_dir / "safe.png")

    _hass, client = await make_ha_client(ext_dir)

    http_traversal_suffixes = [
        "../outside/secret.txt",
        "sub/../../outside/secret.txt",
        "..",
        ".",
        "%2e%2e%2foutside%2fsecret.txt",
        "sub/%2e%2e/%2e%2e/outside/secret.txt",
        "%2E%2e/outside/secret.txt",
        "%252e%252e%252foutside%252fsecret.txt",
        "%25%32%65%25%32%65%25%32%66outside/secret.txt",
        "sub%5c..%5c..%5coutside%5csecret.txt",
        "sub%5C..%5C..%5Coutside%5Csecret.txt",
        "safe.png%00.jpg",
        "C:%5csecret.txt",
        "C:secret.txt",
        "//etc/passwd",
        "file_escape.png",
        "dir_escape/secret.txt",
        "dir_escape/missing.txt",
        "dangling_escape.png",
        "relative_dangling.png",
    ]

    for suffix in http_traversal_suffixes:
        raw_asset_url = yarl.URL(
            f"http://{client.host}:{client.port}/api/ha_enhance/assets/{suffix}",
            encoded=True,
        )
        async with client.session.get(raw_asset_url, headers=AUTH_HEADERS) as resp:
            assert resp.status == 403, f"Expected 403 for asset GET {suffix!r}, got {resp.status}"

    # Verify sign-paths also rejects the full matrix (including literal backslash and NUL)
    sign_matrix = [
        *http_traversal_suffixes,
        "",
        "/etc/passwd",
        "sub\\..\\secret.txt",
        "safe.png\x00.jpg",
        "C:\\secret.txt",
    ]
    for path_item in sign_matrix:
        sign_resp = await client.post(
            "/api/ha_enhance/sign-paths",
            headers=AUTH_HEADERS,
            json={"paths": [path_item]},
        )
        assert sign_resp.status == 403, f"Expected 403 for sign-paths {path_item!r}, got {sign_resp.status}"

    # Verify /ha-enhance/ entrypoint static bundle route rejects traversal too
    for ep_suffix in [
        "../manifest.json",
        "%2e%2e/manifest.json",
        "%252e%252e%252fmanifest.json",
        "sub%5c..%5cmanifest.json",
        "index.html%00.js",
        "C:manifest.json",
    ]:
        ep_url = yarl.URL(
            f"http://{client.host}:{client.port}/ha-enhance/{ep_suffix}",
            encoded=True,
        )
        async with client.session.get(ep_url) as ep_resp:
            assert ep_resp.status == 403, f"Expected 403 for entrypoint GET {ep_suffix!r}, got {ep_resp.status}"

    # Safe non-existent asset, safe dangling inside root, and directory -> 404
    for missing_safe in ["missing.png", "dangling_inside.png", "sub"]:
        resp_404 = await client.get(
            f"/api/ha_enhance/assets/{missing_safe}",
            headers=AUTH_HEADERS,
        )
        assert resp_404.status == 404, f"Expected 404 for {missing_safe!r}, got {resp_404.status}"

    # Safe symlink inside root -> 200
    resp_alias = await client.get("/api/ha_enhance/assets/safe_alias.png", headers=AUTH_HEADERS)
    assert resp_alias.status == 200
    assert await resp_alias.read() == b"SAFE"


async def test_slice5_missing_external_root_returns_404_on_asset(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 5: missing external root returns 404 for safe asset path and 403 for traversal."""
    _hass, client = await make_ha_client(tmp_path / "missing-root")

    resp_404 = await client.get("/api/ha_enhance/assets/floor-a.png", headers=AUTH_HEADERS)
    assert resp_404.status == 404

    resp_403_url = yarl.URL(
        f"http://{client.host}:{client.port}/api/ha_enhance/assets/%2e%2e/secret.txt",
        encoded=True,
    )
    async with client.session.get(resp_403_url, headers=AUTH_HEADERS) as resp_403:
        assert resp_403.status == 403
