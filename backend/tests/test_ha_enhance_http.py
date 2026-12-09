"""HTTP-boundary tests for HA Enhance custom integration."""

from __future__ import annotations

from datetime import timedelta
import json
import os
from pathlib import Path
from typing import Any

import pytest
import yarl


async def test_slice1_entrypoint_redirect_launcher_and_sidebar(
    tmp_path: Path,
    make_ha_client: Any,
) -> None:
    """Slice 1: /ha-enhance redirect, standalone entrypoint, launcher JS, and sidebar."""
    from custom_components.ha_enhance import async_unload_integration

    hass, client = await make_ha_client(tmp_path)

    assert "ha-enhance-launcher" in hass.registered_panels
    panel = hass.registered_panels["ha-enhance-launcher"]
    assert panel["webcomponent_name"] == "ha-enhance-panel-launcher"
    assert panel["module_url"] == "/ha-enhance/panel-launcher.js"
    assert panel["sidebar_title"] == "HA Enhance"
    assert panel["sidebar_icon"] == "mdi:floor-plan"
    assert panel["embed_iframe"] is False
    assert panel["require_admin"] is False

    redirect_resp = await client.get("/ha-enhance", allow_redirects=False)
    assert redirect_resp.status == 302
    assert redirect_resp.headers["Location"] == "/ha-enhance/"

    index_resp = await client.get("/ha-enhance/")
    assert index_resp.status == 200
    assert index_resp.headers["Cache-Control"] == "no-cache"
    assert "text/html" in index_resp.headers["Content-Type"]
    assert "HA Enhance" in await index_resp.text()

    launcher_resp = await client.get("/ha-enhance/panel-launcher.js")
    assert launcher_resp.status == 200
    assert launcher_resp.headers["Cache-Control"] == "no-cache"
    js_body = await launcher_resp.text()
    assert "ha-enhance-panel-launcher" in js_body
    assert 'window.location.replace("/ha-enhance/")' in js_body
    assert 'href="/ha-enhance/"' in js_body
    assert "Open HA Enhance" in js_body

    missing_resp = await client.get("/ha-enhance/nonexistent.js")
    assert missing_resp.status == 404

    await async_unload_integration(hass)
    assert ("ha-enhance-launcher", False) in hass.removed_panels
    assert "ha-enhance-launcher" not in hass.registered_panels


async def test_slice1_sidebar_and_config_validation(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
) -> None:
    """Slice 1: sidebar toggle, strict schema validation, and hass.config.path resolution."""
    hass_off, _ = await make_ha_client(
        tmp_path,
        extra_config={"show_in_sidebar": False},
    )
    assert hass_off.registered_panels == {}

    # Relative config_dir resolves via hass.config.path(...)
    rel_assets = tmp_path / "ha_home" / "custom_assets"
    rel_assets.mkdir(parents=True)
    (rel_assets / "config.yaml").write_text("source: relative\n", encoding="utf-8")
    _hass_rel, client_rel = await make_ha_client(
        "custom_assets",
        ha_config_dir=tmp_path / "ha_home",
    )
    rel_resp = await client_rel.get(
        "/api/ha_enhance/config",
        headers=auth_headers,
    )
    assert rel_resp.status == 200
    assert (await rel_resp.json())["source"] == "relative"

    # Omitted config_dir defaults to hass.config.path("ha_enhance")
    default_assets = tmp_path / "ha_home_default" / "ha_enhance"
    default_assets.mkdir(parents=True)
    (default_assets / "config.yaml").write_text("source: default_dir\n", encoding="utf-8")
    _hass_def, client_def = await make_ha_client(
        None,
        ha_config_dir=tmp_path / "ha_home_default",
    )
    def_resp = await client_def.get(
        "/api/ha_enhance/config",
        headers=auth_headers,
    )
    assert def_resp.status == 200
    assert (await def_resp.json())["source"] == "default_dir"

    # Invalid configuration values fail setup cleanly instead of coercing strings
    for bad_cfg in [
        {"show_in_sidebar": "false"},
        {"sidebar_title": 123},
        {"sidebar_title": "   "},
        {"sidebar_icon": ""},
        {"config_dir": 42},
    ]:
        await make_ha_client(tmp_path, extra_config=bad_cfg, expect_setup=False)

    from custom_components.ha_enhance import async_setup
    from ha_harness import HomeAssistant

    assert await async_setup(HomeAssistant(), {"ha_enhance": "not-a-dict"}) is False


async def test_slice2_config_auth_yaml_hot_reload_and_etag(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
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

    unauth = await client.get("/api/ha_enhance/config")
    assert unauth.status == 401

    resp1 = await client.get("/api/ha_enhance/config", headers=auth_headers)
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

    # Strong and weak (RFC 9110) If-None-Match -> 304
    for inm in [etag1, f"W/{etag1}", f'"stale", W/{etag1}']:
        not_mod = await client.get(
            "/api/ha_enhance/config",
            headers={**auth_headers, "If-None-Match": inm},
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
        headers={**auth_headers, "If-None-Match": etag1},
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
        headers={**auth_headers, "If-None-Match": etag2},
    )
    assert not_mod2.status == 304


async def test_slice2_config_yml_and_json_fallback_precedence(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
) -> None:
    """Slice 2: supports config.yml and config.json fallback with config.yaml precedence."""
    (tmp_path / "config.json").write_text(
        json.dumps({"source": "json", "floors": []}),
        encoding="utf-8",
    )
    _hass, client = await make_ha_client(tmp_path)

    resp_json = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_json.status == 200
    assert (await resp_json.json())["source"] == "json"

    (tmp_path / "config.yml").write_text("source: yml\nfloors: []\n", encoding="utf-8")
    resp_yml = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_yml.status == 200
    assert (await resp_yml.json())["source"] == "yml"

    (tmp_path / "config.yaml").write_text("source: yaml\nfloors: []\n", encoding="utf-8")
    resp_yaml = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_yaml.status == 200
    assert (await resp_yaml.json())["source"] == "yaml"


async def test_slice3_config_actionable_errors_and_redacted_paths(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
) -> None:
    """Slice 3: missing dir/file, malformed config, permission error, and path redaction."""
    missing_dir = tmp_path / "does-not-exist"
    _hass, missing_client = await make_ha_client(missing_dir)

    resp_missing_dir = await missing_client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_missing_dir.status == 404
    assert resp_missing_dir.headers["Cache-Control"] == "no-cache"
    err_dir_text = await resp_missing_dir.text()
    assert str(tmp_path) not in err_dir_text
    assert json.loads(err_dir_text)["error"]["code"] == "config_dir_missing"

    # config_dir pointing to a regular file -> 404 config_dir_missing (never 500)
    not_a_dir = tmp_path / "regular-file"
    not_a_dir.write_text("hello", encoding="utf-8")
    _hass_file, file_dir_client = await make_ha_client(not_a_dir)
    resp_file_dir = await file_dir_client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_file_dir.status == 404
    file_dir_text = await resp_file_dir.text()
    assert str(tmp_path) not in file_dir_text
    assert json.loads(file_dir_text)["error"]["code"] == "config_dir_missing"

    # Existing external directory with no config files
    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    _hass2, client = await make_ha_client(ext_dir)

    resp_missing_file = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_missing_file.status == 404
    assert resp_missing_file.headers["Cache-Control"] == "no-cache"
    missing_file_text = await resp_missing_file.text()
    assert str(tmp_path) not in missing_file_text
    assert json.loads(missing_file_text)["error"]["code"] == "config_file_missing"

    # Unreadable config.yaml -> 403 config_unreadable (when not running as root)
    cfg_yaml = ext_dir / "config.yaml"
    cfg_yaml.write_text("version: 1\n", encoding="utf-8")
    if os.geteuid() != 0:
        cfg_yaml.chmod(0o000)
        try:
            resp_unreadable = await client.get("/api/ha_enhance/config", headers=auth_headers)
            assert resp_unreadable.status == 403
            unreadable_text = await resp_unreadable.text()
            assert str(tmp_path) not in unreadable_text
            assert json.loads(unreadable_text)["error"]["code"] == "config_unreadable"
        finally:
            cfg_yaml.chmod(0o644)

    # Malformed YAML -> 422 config_parse_error
    cfg_yaml.write_text("floors:\n  - [broken\n", encoding="utf-8")
    resp_bad_yaml = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_bad_yaml.status == 422
    assert resp_bad_yaml.headers["Cache-Control"] == "no-cache"
    assert (await resp_bad_yaml.json())["error"]["code"] == "config_parse_error"

    # Non-dict / empty / NaN YAML -> 422 config_invalid_format
    for bad_content in ["- item1\n- item2\n", "", "bad_number: .nan\n"]:
        cfg_yaml.write_text(bad_content, encoding="utf-8")
        resp_invalid = await client.get("/api/ha_enhance/config", headers=auth_headers)
        assert resp_invalid.status == 422
        assert (await resp_invalid.json())["error"]["code"] == "config_invalid_format"

    # Malformed JSON -> 422 config_parse_error
    cfg_yaml.unlink()
    cfg_json = ext_dir / "config.json"
    cfg_json.write_text("{not-json", encoding="utf-8")
    resp_bad_json = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_bad_json.status == 422
    assert (await resp_bad_json.json())["error"]["code"] == "config_parse_error"
    cfg_json.unlink()

    # Symlinked config.yaml escaping external root -> 403 without leaking host path
    outside_secret = tmp_path / "outside.yaml"
    outside_secret.write_text("secret: true\n", encoding="utf-8")
    cfg_yaml.symlink_to(outside_secret)
    resp_symlink = await client.get("/api/ha_enhance/config", headers=auth_headers)
    assert resp_symlink.status == 403
    symlink_text = await resp_symlink.text()
    assert str(tmp_path) not in symlink_text
    assert json.loads(symlink_text)["error"]["code"] == "config_path_forbidden"


async def test_slice4_signed_asset_delivery_and_auth_checks(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
    fake_clock: list[float],
) -> None:
    """Slice 4: native authSig signing, HEAD, SAFE_QUERY_PARAMS, CSP sandbox & expiry."""
    from homeassistant.components.http.auth import async_sign_path

    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    sub_dir = ext_dir / "sub"
    sub_dir.mkdir()

    png_bytes = b"\x89PNG\r\n\x1a\nfake-floor-image"
    svg_bytes = b"<svg xmlns='http://www.w3.org/2000/svg'></svg>"
    spaced_bytes = b"SPACED_FLOOR_BYTES"
    unicode_bytes = b"UNICODE_FLOOR_BYTES"

    (ext_dir / "floor-a.png").write_bytes(png_bytes)
    (sub_dir / "floor-b.svg").write_bytes(svg_bytes)
    (sub_dir / "floor 1.png").write_bytes(spaced_bytes)
    (sub_dir / "平面图 1.png").write_bytes(unicode_bytes)
    (sub_dir / "FLOOR-UPPER.PNG").write_bytes(png_bytes)

    hass, client = await make_ha_client(ext_dir)

    assert (await client.get("/api/ha_enhance/assets/floor-a.png")).status == 401
    assert (
        await client.post("/api/ha_enhance/sign-paths", json={"paths": ["floor-a.png"]})
    ).status == 401

    # Default expires_in (300s), spaced & Unicode filenames, uppercase extension
    default_sign_resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=auth_headers,
        json={"paths": ["sub/floor 1.png", "sub/平面图 1.png", "sub/FLOOR-UPPER.PNG"]},
    )
    assert default_sign_resp.status == 200
    default_sign_data = await default_sign_resp.json()
    assert default_sign_data["expires_in"] == 300

    for rel, expected in [
        ("sub/floor 1.png", spaced_bytes),
        ("sub/平面图 1.png", unicode_bytes),
        ("sub/FLOOR-UPPER.PNG", png_bytes),
    ]:
        resp = await client.get(default_sign_data["signed_paths"][rel])
        assert resp.status == 200
        assert await resp.read() == expected

    # Custom TTL + <img>-style GET + HEAD + SAFE_QUERY_PARAMS
    sign_resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=auth_headers,
        json={"paths": ["floor-a.png", "sub/floor-b.svg"], "expires_in": 60},
    )
    assert sign_resp.status == 200
    assert sign_resp.headers["Cache-Control"] == "no-store"
    sign_data = await sign_resp.json()
    assert sign_data["expires_in"] == 60
    signed_a = sign_data["signed_paths"]["floor-a.png"]
    signed_b = sign_data["signed_paths"]["sub/floor-b.svg"]
    assert signed_a.startswith("/api/ha_enhance/assets/floor-a.png?authSig=")

    img_resp_a = await client.get(signed_a)
    assert img_resp_a.status == 200
    assert await img_resp_a.read() == png_bytes
    assert img_resp_a.headers["X-Content-Type-Options"] == "nosniff"
    assert (
        img_resp_a.headers["Content-Security-Policy"]
        == "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    )
    assert img_resp_a.headers["Cache-Control"] == "private, no-cache"

    head_resp = await client.head(signed_a)
    assert head_resp.status == 200
    assert head_resp.headers["X-Content-Type-Options"] == "nosniff"
    assert (
        head_resp.headers["Content-Security-Policy"]
        == "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    )

    # SAFE_QUERY_PARAMS (?width=...&height=...) allowed alongside authSig
    safe_resized_resp = await client.get(f"{signed_a}&width=800&height=600")
    assert safe_resized_resp.status == 200
    assert await safe_resized_resp.read() == png_bytes

    img_resp_b = await client.get(signed_b)
    assert img_resp_b.status == 200
    assert await img_resp_b.read() == svg_bytes
    assert (
        img_resp_b.headers["Content-Security-Policy"]
        == "default-src 'none'; style-src 'unsafe-inline'; sandbox"
    )

    bearer_resp = await client.get("/api/ha_enhance/assets/floor-a.png", headers=auth_headers)
    assert bearer_resp.status == 200
    assert await bearer_resp.read() == png_bytes

    # Tampered signature, wrong path, unknown query param, wrong HTTP method
    tampered = signed_a[:-4] + ("AAAA" if not signed_a.endswith("AAAA") else "BBBB")
    assert (await client.get(tampered)).status == 401

    sig_a_token = yarl.URL(signed_a).query["authSig"]
    assert (
        await client.get(f"/api/ha_enhance/assets/sub/floor-b.svg?authSig={sig_a_token}")
    ).status == 401
    assert (await client.get(f"{signed_a}&extra=1")).status == 401
    assert (await client.post(signed_a)).status == 405

    signed_post_endpoint = async_sign_path(
        hass,
        "/api/ha_enhance/sign-paths",
        timedelta(seconds=60),
        refresh_token_id="rt-test-user",
    )
    assert (
        await client.post(signed_post_endpoint, json={"paths": ["floor-a.png"]})
    ).status == 401

    # Expired authSig & revoked refresh token
    fake_clock[0] += 61
    assert (await client.get(signed_a)).status == 401

    fake_clock[0] -= 50
    assert (await client.get(signed_b)).status == 200
    hass.auth.revoke_refresh_token("rt-test-user")
    assert (await client.get(signed_b)).status == 401


@pytest.mark.parametrize(
    "payload",
    [
        ["floor-a.png"],
        {},
        {"paths": "floor-a.png"},
        {"paths": [123]},
        {"paths": [f"f{i}.png" for i in range(101)]},
        {"paths": ["floor-a.png"], "expires_in": 0},
        {"paths": ["floor-a.png"], "expires_in": -10},
        {"paths": ["floor-a.png"], "expires_in": 3601},
        {"paths": ["floor-a.png"], "expires_in": True},
        {"paths": ["floor-a.png"], "expires_in": "60"},
    ],
)
async def test_slice4_sign_paths_invalid_payloads_return_400(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
    payload: Any,
) -> None:
    """Slice 4: invalid JSON, batch overflow, or invalid TTL payloads return 400."""
    _hass, client = await make_ha_client(tmp_path)

    bad_json = await client.post(
        "/api/ha_enhance/sign-paths",
        headers={**auth_headers, "Content-Type": "application/json"},
        data="{bad-json",
    )
    assert bad_json.status == 400

    resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=auth_headers,
        json=payload,
    )
    assert resp.status == 400


@pytest.mark.parametrize(
    "suffix",
    [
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
        # Dotfiles and dotdirs
        ".env",
        ".storage/auth",
        ".hidden.png",
        "sub/.secret.png",
        "%2ehidden.png",
        # Disallowed extensions
        "config.yaml",
        "secrets.yaml",
        "config.json",
        "script.py",
        "noext",
        # Query / fragment injection in path
        "safe.png%3Fevil=1",
        "safe.png%23frag",
        # Symlink escapes
        "file_escape.png",
        "dir_escape/secret.txt",
        "dir_escape/missing.png",
        "dangling_escape.png",
        "relative_dangling.png",
    ],
)
async def test_slice5_asset_traversal_dotfile_and_extension_matrix(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
    suffix: str,
) -> None:
    """Slice 5: traversal, dotfiles, disallowed extensions, query/fragment, and symlinks -> 403."""
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir()
    (outside_dir / "secret.txt").write_bytes(b"TOP_SECRET")

    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    sub_dir = ext_dir / "sub"
    sub_dir.mkdir()
    (sub_dir / "safe.png").write_bytes(b"SAFE")
    (ext_dir / "config.yaml").write_text("version: 1\n", encoding="utf-8")
    (ext_dir / ".hidden.png").write_bytes(b"HIDDEN")
    (ext_dir / "file_escape.png").symlink_to(outside_dir / "secret.txt")
    (ext_dir / "dir_escape").symlink_to(outside_dir)
    (ext_dir / "dangling_escape.png").symlink_to(outside_dir / "does-not-exist.png")
    (ext_dir / "relative_dangling.png").symlink_to(Path("../outside/ghost.png"))

    _hass, client = await make_ha_client(ext_dir)

    raw_asset_url = yarl.URL(
        f"http://{client.host}:{client.port}/api/ha_enhance/assets/{suffix}",
        encoded=True,
    )
    async with client.session.get(raw_asset_url, headers=auth_headers) as resp:
        assert resp.status == 403
        assert str(tmp_path) not in await resp.text()

    sign_resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=auth_headers,
        json={"paths": [suffix]},
    )
    assert sign_resp.status == 403
    assert str(tmp_path) not in await sign_resp.text()


@pytest.mark.parametrize(
    "raw_path",
    [
        "",
        "/etc/passwd",
        "sub\\..\\secret.png",
        "safe.png\x00.png",
        "C:\\secret.png",
        "safe.png?evil=1",
        "safe.png#frag",
    ],
)
async def test_slice5_sign_paths_raw_forbidden_vectors_return_403(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
    raw_path: str,
) -> None:
    """Slice 5: literal NUL, backslash, drive, absolute, empty, and ?/# fail 403 in sign-paths."""
    _hass, client = await make_ha_client(tmp_path)
    sign_resp = await client.post(
        "/api/ha_enhance/sign-paths",
        headers=auth_headers,
        json={"paths": [raw_path]},
    )
    assert sign_resp.status == 403


@pytest.mark.parametrize(
    "ep_suffix",
    [
        "../manifest.json",
        "%2e%2e/manifest.json",
        "%252e%252e%252fmanifest.json",
        "sub%5c..%5cmanifest.json",
        "index.html%00.js",
        "C:manifest.json",
        ".hidden.js",
        "bundle.py",
        "index.html%3Ffoo=1",
    ],
)
async def test_slice5_entrypoint_traversal_and_extension_matrix(
    tmp_path: Path,
    make_ha_client: Any,
    ep_suffix: str,
) -> None:
    """Slice 5: /ha-enhance/ entrypoint rejects traversal, dotfiles, and non-web extensions."""
    _hass, client = await make_ha_client(tmp_path)
    ep_url = yarl.URL(
        f"http://{client.host}:{client.port}/ha-enhance/{ep_suffix}",
        encoded=True,
    )
    async with client.session.get(ep_url) as ep_resp:
        assert ep_resp.status == 403


async def test_slice5_safe_missing_and_internal_symlinks(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
) -> None:
    """Slice 5: missing safe asset -> 404 (no host path leak), safe internal symlink -> 200."""
    ext_dir = tmp_path / "external"
    ext_dir.mkdir()
    sub_dir = ext_dir / "sub"
    sub_dir.mkdir()
    (sub_dir / "safe.png").write_bytes(b"SAFE")
    (ext_dir / "dangling_inside.png").symlink_to(ext_dir / "missing-inside.png")
    (ext_dir / "safe_alias.png").symlink_to(sub_dir / "safe.png")

    _hass, client = await make_ha_client(ext_dir)

    for missing_safe in ["missing.png", "dangling_inside.png", "sub/subdir.png"]:
        resp_404 = await client.get(
            f"/api/ha_enhance/assets/{missing_safe}",
            headers=auth_headers,
        )
        assert resp_404.status == 404
        assert str(tmp_path) not in await resp_404.text()

    resp_alias = await client.get("/api/ha_enhance/assets/safe_alias.png", headers=auth_headers)
    assert resp_alias.status == 200
    assert await resp_alias.read() == b"SAFE"


async def test_slice5_missing_external_root_returns_404_on_asset(
    tmp_path: Path,
    make_ha_client: Any,
    auth_headers: dict[str, str],
) -> None:
    """Slice 5: missing external root returns 404 for safe asset path and 403 for traversal."""
    _hass, client = await make_ha_client(tmp_path / "missing-root")

    resp_404 = await client.get("/api/ha_enhance/assets/floor-a.png", headers=auth_headers)
    assert resp_404.status == 404
    assert str(tmp_path) not in await resp_404.text()

    resp_403_url = yarl.URL(
        f"http://{client.host}:{client.port}/api/ha_enhance/assets/%2e%2e/secret.txt",
        encoded=True,
    )
    async with client.session.get(resp_403_url, headers=auth_headers) as resp_403:
        assert resp_403.status == 403
