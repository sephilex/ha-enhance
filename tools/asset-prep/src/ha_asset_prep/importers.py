"""Input discovery and validation for Mode A (lights.json) and Mode B (generic folder)."""
from __future__ import annotations

import json
import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from PIL import Image, UnidentifiedImageError

from .models import (
    BASE_EXTENSIONS,
    BLEND_MODES,
    RASTER_BASE_EXTENSIONS,
    RASTER_OVERLAY_EXTENSIONS,
    AnchorSpec,
    AssetPrepError,
    FloorPlanInput,
    OverlaySource,
)
from .validator import resolve_safe_input_path

_BASE_STEM_PRIORITY: tuple[str, ...] = (
    "base",
    "floorplan",
    "00base",
    "00floorplan",
    "00_base",
    "00-base",
    "00_floorplan",
    "00-floorplan",
)


def sanitize_file_slug(raw: str, fallback: str = "asset") -> str:
    """Convert arbitrary text into a lowercase kebab-case filename slug."""
    slug = re.sub(r"[^a-z0-9]+", "-", raw.lower()).strip("-")
    return slug or fallback


def sanitize_entity_slug(raw: str, fallback: str = "overlay") -> str:
    """Convert arbitrary text into a lowercase snake_case Home Assistant object_id."""
    slug = re.sub(r"[^a-z0-9]+", "_", raw.lower()).strip("_")
    return slug or fallback


def format_asset_ref(asset_prefix: str, filename: str) -> str:
    """Join an optional asset prefix cleanly onto an output filename."""
    if not asset_prefix:
        return filename
    prefix = asset_prefix if asset_prefix.endswith("/") else f"{asset_prefix}/"
    return f"{prefix}{filename}"


def _is_positive_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _read_raster_dimensions(path: Path, *, label: str) -> tuple[int, int]:
    """Decode a raster image fully to ensure readability and verify pixel dimensions."""
    try:
        with Image.open(path) as img:
            img.load()
            width, height = img.size
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise AssetPrepError(f"Failed to read {label} '{path.name}': {exc}") from exc
    if width <= 0 or height <= 0:
        raise AssetPrepError(f"Invalid zero dimensions on {label} '{path.name}'")
    return width, height


def _parse_svg_length(raw: str | None) -> int | None:
    if not raw:
        return None
    match = re.match(r"^\s*([0-9]+(?:\.[0-9]+)?)(?:px)?\s*$", raw)
    if not match:
        return None
    val = float(match.group(1))
    if val > 0 and val.is_integer():
        return int(val)
    return int(round(val)) if val > 0 else None


def _read_svg_dimensions(path: Path) -> tuple[int, int] | None:
    """Extract positive integer dimensions from an SVG viewBox or width/height attributes."""
    try:
        root = ET.fromstring(path.read_text(encoding="utf-8"))
    except (OSError, ET.ParseError) as exc:
        raise AssetPrepError(f"Failed to read SVG base image '{path.name}': {exc}") from exc

    view_box = root.attrib.get("viewBox") or root.attrib.get("viewbox")
    if view_box:
        parts = re.split(r"[\s,]+", view_box.strip())
        if len(parts) == 4:
            try:
                w = float(parts[2])
                h = float(parts[3])
            except ValueError:
                w = h = 0.0
            if w > 0 and h > 0:
                return int(round(w)), int(round(h))

    w_attr = _parse_svg_length(root.attrib.get("width"))
    h_attr = _parse_svg_length(root.attrib.get("height"))
    if w_attr and h_attr:
        return w_attr, h_attr
    return None


def _parse_anchor(raw_anchor: Any, *, item_id: str, entity_id: str, label: str | None) -> AnchorSpec | None:
    if raw_anchor is None:
        return None
    if not isinstance(raw_anchor, dict):
        raise AssetPrepError(f"Invalid anchor for '{item_id}': expected object with x and y")
    raw_x = raw_anchor.get("x")
    raw_y = raw_anchor.get("y")
    if not (_is_finite_number(raw_x) and _is_finite_number(raw_y)):
        raise AssetPrepError(f"Invalid anchor coordinates for '{item_id}': x and y must be finite numbers")
    x = float(raw_x)
    y = float(raw_y)
    if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
        raise AssetPrepError(
            f"Out-of-bounds anchor for '{item_id}': x={x}, y={y} must lie within [0, 1]"
        )
    return AnchorSpec(id=item_id, x=x, y=y, entity_id=entity_id, label=label)


def _resolve_entity_id(
    item: dict[str, Any],
    *,
    item_id: str,
    file_stem: str,
    entity_map: dict[str, str],
    default_domain: str,
) -> str:
    """Resolve HA entityId: --entity-map > explicit entityId > lights[0] > deterministic slug."""
    candidate_keys: list[str] = [item_id]
    for attr in ("groupId", "itemId", "name"):
        val = item.get(attr)
        if isinstance(val, str) and val.strip():
            candidate_keys.append(val.strip())
    candidate_keys.append(file_stem)

    for key in candidate_keys:
        if key in entity_map:
            return entity_map[key]

    explicit = item.get("entityId")
    if isinstance(explicit, str) and explicit.strip():
        return explicit.strip()

    lights = item.get("lights")
    if lights is not None:
        if not isinstance(lights, list):
            raise AssetPrepError(f"Item '{item_id}' lights field must be an array of strings")
        for entry in lights:
            if not isinstance(entry, str):
                raise AssetPrepError(f"Item '{item_id}' lights array contains non-string entry")
            if entry.strip():
                return entry.strip()

    fallback = "item" if default_domain == "media_player" else "overlay"
    return f"{default_domain}.{sanitize_entity_slug(item_id, fallback=fallback)}"


def _register_entity_id(
    seen_entity_ids: dict[str, str],
    entity_id: str,
    source_label: str,
) -> None:
    if entity_id in seen_entity_ids:
        raise AssetPrepError(
            f"Resolved entityId '{entity_id}' collides between "
            f"'{seen_entity_ids[entity_id]}' and '{source_label}'; "
            "adjust the source manifest or --entity-map to disambiguate."
        )
    seen_entity_ids[entity_id] = source_label


def _parse_lights_json_items(
    raw_items: Any,
    *,
    section_name: str,
    default_domain: str,
    input_dir: Path,
    source_width: int,
    source_height: int,
    default_blend_mode: str,
    entity_map: dict[str, str],
    seen_ids: set[str],
    seen_entity_ids: dict[str, str],
) -> tuple[list[OverlaySource], list[AnchorSpec]]:
    if not isinstance(raw_items, list):
        raise AssetPrepError(f"lights.json '{section_name}' must be an array")

    overlays: list[OverlaySource] = []
    anchors: list[AnchorSpec] = []

    for idx, item in enumerate(raw_items):
        context = f"{section_name}[{idx}]"
        if not isinstance(item, dict):
            raise AssetPrepError(f"{context} must be a JSON object")

        raw_id = item.get("id")
        if not isinstance(raw_id, str) or not raw_id.strip():
            raise AssetPrepError(f"{context}.id must be a non-empty string")
        item_id = raw_id.strip()
        if item_id in seen_ids:
            raise AssetPrepError(f"Duplicate overlay id '{item_id}' in lights.json")
        seen_ids.add(item_id)

        raw_name = item.get("name")
        if raw_name is not None and not isinstance(raw_name, str):
            raise AssetPrepError(f"{context}.name must be a string")
        label = raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else None

        file_path = resolve_safe_input_path(
            input_dir,
            item.get("file"),
            field_name=f"{context}.file",
        )
        if file_path.suffix.lower() not in RASTER_OVERLAY_EXTENSIONS:
            raise AssetPrepError(
                f"{context}.file must be a .png or .webp overlay image (got '{file_path.name}')"
            )

        width, height = _read_raster_dimensions(file_path, label=f"overlay {context}")
        if (width, height) != (source_width, source_height):
            raise AssetPrepError(
                f"Overlay '{item_id}' dimensions {(width, height)} do not match "
                f"source resolution {(source_width, source_height)}"
            )

        item_blend = item.get("blendMode")
        if item_blend is not None:
            if not isinstance(item_blend, str) or item_blend not in BLEND_MODES:
                raise AssetPrepError(
                    f"{context}.blendMode '{item_blend}' must be one of {', '.join(BLEND_MODES)}"
                )
            blend_mode = item_blend
        else:
            blend_mode = default_blend_mode

        entity_id = _resolve_entity_id(
            item,
            item_id=item_id,
            file_stem=file_path.stem,
            entity_map=entity_map,
            default_domain=default_domain,
        )
        _register_entity_id(seen_entity_ids, entity_id, f"{context} ({item_id})")
        anchor = _parse_anchor(
            item.get("anchor"),
            item_id=item_id,
            entity_id=entity_id,
            label=label,
        )
        if anchor is not None:
            anchors.append(anchor)

        overlays.append(
            OverlaySource(
                id=item_id,
                source_path=file_path,
                entity_id=entity_id,
                blend_mode=blend_mode,
                label=label,
            )
        )

    return overlays, anchors


def load_lights_json_floor(
    input_dir: Path,
    manifest_path: Path,
    *,
    floor_id_override: str | None,
    base_override: str | None,
    default_blend_mode: str,
    entity_map: dict[str, str],
) -> FloorPlanInput:
    """Parse and pre-flight validate a Mode A lights.json floor bundle."""
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AssetPrepError(f"Invalid lights.json JSON syntax at {manifest_path}: {exc}") from exc

    if not isinstance(data, dict):
        raise AssetPrepError(f"lights.json at {manifest_path} must be a JSON object")

    schema_version = data.get("schemaVersion")
    if schema_version is not None and not _is_positive_int(schema_version):
        raise AssetPrepError("lights.json 'schemaVersion' must be a positive integer")

    resolution = data.get("resolution")
    if not isinstance(resolution, dict):
        raise AssetPrepError("lights.json missing required 'resolution' object")
    source_width = resolution.get("width")
    source_height = resolution.get("height")
    if not (_is_positive_int(source_width) and _is_positive_int(source_height)):
        raise AssetPrepError(
            "lights.json 'resolution' must specify positive integer 'width' and 'height'"
        )

    if base_override is not None:
        base_path = resolve_safe_input_path(input_dir, base_override, field_name="--base")
    else:
        base_path = resolve_safe_input_path(
            input_dir, data.get("baseImage"), field_name="lights.json baseImage"
        )

    if "floorPlanImage" in data and data["floorPlanImage"] is not None:
        resolve_safe_input_path(
            input_dir,
            data["floorPlanImage"],
            field_name="lights.json floorPlanImage",
            must_exist=False,
        )

    base_ext = base_path.suffix.lower()
    if base_ext not in BASE_EXTENSIONS:
        raise AssetPrepError(f"Unsupported base image extension '{base_ext}' for '{base_path.name}'")
    if base_ext in RASTER_BASE_EXTENSIONS:
        base_w, base_h = _read_raster_dimensions(base_path, label="base image")
        if (base_w, base_h) != (source_width, source_height):
            raise AssetPrepError(
                f"Base image '{base_path.name}' dimensions {(base_w, base_h)} do not match "
                f"resolution {(source_width, source_height)}"
            )
    else:
        _read_svg_dimensions(base_path)

    if "groups" not in data:
        raise AssetPrepError("lights.json missing required 'groups' array")

    seen_ids: set[str] = set()
    seen_entity_ids: dict[str, str] = {}
    group_overlays, group_anchors = _parse_lights_json_items(
        data["groups"],
        section_name="groups",
        default_domain="light",
        input_dir=input_dir,
        source_width=source_width,
        source_height=source_height,
        default_blend_mode=default_blend_mode,
        entity_map=entity_map,
        seen_ids=seen_ids,
        seen_entity_ids=seen_entity_ids,
    )

    screen_overlays: list[OverlaySource] = []
    screen_anchors: list[AnchorSpec] = []
    if data.get("screens") is not None:
        screen_overlays, screen_anchors = _parse_lights_json_items(
            data["screens"],
            section_name="screens",
            default_domain="media_player",
            input_dir=input_dir,
            source_width=source_width,
            source_height=source_height,
            default_blend_mode=default_blend_mode,
            entity_map=entity_map,
            seen_ids=seen_ids,
            seen_entity_ids=seen_entity_ids,
        )

    raw_floor_id = floor_id_override or data.get("floorId")
    if isinstance(raw_floor_id, str) and raw_floor_id.strip():
        floor_id = sanitize_file_slug(raw_floor_id, fallback="floor")
    else:
        floor_id = sanitize_file_slug(input_dir.name, fallback="floor")

    return FloorPlanInput(
        mode="lights-json",
        floor_id=floor_id,
        base_path=base_path,
        source_width=source_width,
        source_height=source_height,
        overlays=[*group_overlays, *screen_overlays],
        anchors=[*group_anchors, *screen_anchors],
    )


def _discover_base_image(input_dir: Path) -> Path:
    files = sorted(
        (p for p in input_dir.iterdir() if p.is_file() and not p.name.startswith(".")),
        key=lambda p: p.name.lower(),
    )
    by_stem_ext = {(p.stem.lower(), p.suffix.lower()): p for p in files}

    for stem in _BASE_STEM_PRIORITY:
        for ext in BASE_EXTENSIONS:
            match = by_stem_ext.get((stem, ext))
            if match is not None:
                return match

    for prefix in ("00base", "00floorplan"):
        for ext in BASE_EXTENSIONS:
            for candidate in files:
                if candidate.stem.lower().startswith(prefix) and candidate.suffix.lower() == ext:
                    return candidate

    raise AssetPrepError(
        f"Could not discover base image in '{input_dir}'; provide --base or name it base.png/floorplan.png/00base.*"
    )


def load_folder_floor(
    input_dir: Path,
    *,
    floor_id_override: str | None,
    base_override: str | None,
    default_blend_mode: str,
    entity_map: dict[str, str],
) -> FloorPlanInput:
    """Discover and pre-flight validate a Mode B generic artwork folder."""
    if base_override is not None:
        base_path = resolve_safe_input_path(input_dir, base_override, field_name="--base")
    else:
        base_path = _discover_base_image(input_dir)

    base_ext = base_path.suffix.lower()
    if base_ext not in BASE_EXTENSIONS:
        raise AssetPrepError(f"Unsupported base image extension '{base_ext}' for '{base_path.name}'")

    overlay_files = sorted(
        (
            p
            for p in input_dir.iterdir()
            if p.is_file()
            and not p.name.startswith(".")
            and p.resolve() != base_path.resolve()
            and p.suffix.lower() in RASTER_OVERLAY_EXTENSIONS
        ),
        key=lambda p: p.name.lower(),
    )

    source_dims: tuple[int, int] | None = None
    if base_ext in RASTER_BASE_EXTENSIONS:
        source_dims = _read_raster_dimensions(base_path, label="base image")
    else:
        source_dims = _read_svg_dimensions(base_path)

    if source_dims is None:
        if not overlay_files:
            raise AssetPrepError(
                f"Cannot determine canvas dimensions for SVG base '{base_path.name}' with no overlays"
            )
        source_dims = _read_raster_dimensions(overlay_files[0], label="overlay image")

    source_width, source_height = source_dims
    overlays: list[OverlaySource] = []
    seen_ids: set[str] = set()
    seen_entity_ids: dict[str, str] = {}

    for overlay_path in overlay_files:
        w, h = _read_raster_dimensions(overlay_path, label="overlay image")
        if (w, h) != (source_width, source_height):
            raise AssetPrepError(
                f"Overlay '{overlay_path.name}' dimensions {(w, h)} do not match "
                f"base resolution {(source_width, source_height)}"
            )
        base_id = sanitize_file_slug(overlay_path.stem, fallback="overlay")
        overlay_id = base_id
        suffix = 2
        while overlay_id in seen_ids:
            overlay_id = f"{base_id}-{suffix}"
            suffix += 1
        seen_ids.add(overlay_id)

        entity_id = entity_map.get(overlay_id) or entity_map.get(overlay_path.stem)
        if not entity_id:
            entity_id = f"light.{sanitize_entity_slug(overlay_path.stem, fallback='overlay')}"

        _register_entity_id(seen_entity_ids, entity_id, overlay_path.name)

        overlays.append(
            OverlaySource(
                id=overlay_id,
                source_path=overlay_path,
                entity_id=entity_id,
                blend_mode=default_blend_mode,
            )
        )

    floor_id = sanitize_file_slug(
        floor_id_override if floor_id_override else input_dir.name,
        fallback="floor",
    )

    return FloorPlanInput(
        mode="folder",
        floor_id=floor_id,
        base_path=base_path,
        source_width=source_width,
        source_height=source_height,
        overlays=overlays,
        anchors=[],
    )


def load_floor_input(
    input_dir: Path,
    *,
    manifest_path: Path | None,
    floor_id_override: str | None,
    base_override: str | None,
    default_blend_mode: str,
    entity_map: dict[str, str],
) -> FloorPlanInput:
    """Load either Mode A (lights.json) or Mode B (generic artwork folder)."""
    target_manifest = manifest_path
    if target_manifest is None:
        auto_manifest = input_dir / "lights.json"
        if auto_manifest.is_file():
            target_manifest = auto_manifest

    if target_manifest is not None:
        return load_lights_json_floor(
            input_dir,
            target_manifest,
            floor_id_override=floor_id_override,
            base_override=base_override,
            default_blend_mode=default_blend_mode,
            entity_map=entity_map,
        )

    return load_folder_floor(
        input_dir,
        floor_id_override=floor_id_override,
        base_override=base_override,
        default_blend_mode=default_blend_mode,
        entity_map=entity_map,
    )
