"""Programmatic generation of sanitized demo glow assets and floor manifests."""
from __future__ import annotations

import json
import math
import shutil
import tempfile
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

from .cropper import stage_floor_assets, write_file_atomic
from .importers import load_floor_input
from .validator import resolve_schema, validate_manifest_against_schema

DEMO_CANVAS_WIDTH = 1600
DEMO_CANVAS_HEIGHT = 1000


@dataclass(frozen=True, slots=True)
class _GlowStop:
    offset: float
    rgb: tuple[int, int, int]
    alpha: float


@dataclass(frozen=True, slots=True)
class _DemoLightSpec:
    id: str
    entity_id: str
    label: str
    center_x: int
    center_y: int
    width: int
    height: int
    anchor_x: float
    anchor_y: float
    stops: tuple[_GlowStop, ...]


@dataclass(frozen=True, slots=True)
class _DemoFloorSpec:
    floor_id: str
    base_filename: str
    manifest_filename: str
    lights: tuple[_DemoLightSpec, ...]


DEMO_FLOORS: tuple[_DemoFloorSpec, ...] = (
    _DemoFloorSpec(
        floor_id="ground",
        base_filename="ground-floor.svg",
        manifest_filename="ground.manifest.json",
        lights=(
            _DemoLightSpec(
                id="overlay-living-ceiling",
                entity_id="light.demo_living_ceiling",
                label="Living Ceiling",
                center_x=496,
                center_y=420,
                width=600,
                height=480,
                anchor_x=0.31,
                anchor_y=0.42,
                stops=(
                    _GlowStop(0.0, (251, 191, 36), 0.72),
                    _GlowStop(0.45, (245, 158, 11), 0.32),
                    _GlowStop(1.0, (245, 158, 11), 0.0),
                ),
            ),
            _DemoLightSpec(
                id="overlay-kitchen-island",
                entity_id="light.demo_kitchen_island",
                label="Kitchen Island",
                center_x=1120,
                center_y=380,
                width=540,
                height=420,
                anchor_x=0.70,
                anchor_y=0.38,
                stops=(
                    _GlowStop(0.0, (253, 230, 138), 0.68),
                    _GlowStop(0.50, (245, 158, 11), 0.28),
                    _GlowStop(1.0, (245, 158, 11), 0.0),
                ),
            ),
        ),
    ),
    _DemoFloorSpec(
        floor_id="upper",
        base_filename="upper-floor.svg",
        manifest_filename="upper.manifest.json",
        lights=(
            _DemoLightSpec(
                id="overlay-studio-desk",
                entity_id="light.demo_studio_desk",
                label="Studio Desk",
                center_x=480,
                center_y=410,
                width=520,
                height=420,
                anchor_x=0.30,
                anchor_y=0.41,
                stops=(
                    _GlowStop(0.0, (251, 191, 36), 0.70),
                    _GlowStop(0.48, (245, 158, 11), 0.30),
                    _GlowStop(1.0, (245, 158, 11), 0.0),
                ),
            ),
            _DemoLightSpec(
                id="overlay-bedroom-lamp",
                entity_id="light.demo_bedroom_lamp",
                label="Bedroom Lamp",
                center_x=1216,
                center_y=540,
                width=480,
                height=420,
                anchor_x=0.76,
                anchor_y=0.54,
                stops=(
                    _GlowStop(0.0, (252, 211, 77), 0.65),
                    _GlowStop(0.48, (217, 119, 6), 0.28),
                    _GlowStop(1.0, (217, 119, 6), 0.0),
                ),
            ),
        ),
    ),
)


def _interpolate_stops(dist: float, stops: tuple[_GlowStop, ...]) -> tuple[int, int, int, int]:
    if dist >= 1.0:
        last = stops[-1]
        return (last.rgb[0], last.rgb[1], last.rgb[2], 0)
    for idx in range(len(stops) - 1):
        a = stops[idx]
        b = stops[idx + 1]
        if a.offset <= dist <= b.offset:
            span = max(b.offset - a.offset, 1e-9)
            t = (dist - a.offset) / span
            r = round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * t)
            g = round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * t)
            bl = round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * t)
            alpha = round((a.alpha + (b.alpha - a.alpha) * t) * 255)
            return (r, g, bl, alpha)
    return (stops[-1].rgb[0], stops[-1].rgb[1], stops[-1].rgb[2], 0)


def _render_radial_glow_patch(stops: tuple[_GlowStop, ...], patch_size: int = 256) -> Image.Image:
    """Render a symmetric radial gradient patch with strict zero-alpha outside radius 1."""
    pixels = bytearray(patch_size * patch_size * 4)
    half = (patch_size - 1) / 2.0
    pos = 0
    for y in range(patch_size):
        dy = (y - half) / half
        for x in range(patch_size):
            dx = (x - half) / half
            dist = math.hypot(dx, dy)
            r, g, b, a = _interpolate_stops(dist, stops)
            pixels[pos] = r
            pixels[pos + 1] = g
            pixels[pos + 2] = b
            pixels[pos + 3] = a
            pos += 4
    return Image.frombytes("RGBA", (patch_size, patch_size), bytes(pixels))


def _render_full_canvas_glow(spec: _DemoLightSpec) -> Image.Image:
    """Render a full 1600x1000 transparent RGBA canvas containing a single warm-amber glow."""
    patch = _render_radial_glow_patch(spec.stops).resize(
        (spec.width, spec.height),
        resample=Image.Resampling.BILINEAR,
    )
    canvas = Image.new("RGBA", (DEMO_CANVAS_WIDTH, DEMO_CANVAS_HEIGHT), (0, 0, 0, 0))
    left = spec.center_x - spec.width // 2
    top = spec.center_y - spec.height // 2
    canvas.paste(patch, (left, top))
    return canvas


def generate_demo_assets(
    *,
    public_demo_dir: Path,
    manifests_dir: Path,
    schema_path: Path | None = None,
) -> dict[str, list[str]]:
    """Generate cropped content-hashed demo WebPs and validated v1 floor manifests."""
    schema = resolve_schema(schema_path)

    staged_overlays: dict[str, bytes] = {}
    staged_manifests: dict[str, bytes] = {}

    with tempfile.TemporaryDirectory(prefix="ha-demo-prep-") as tmp_root_str:
        tmp_root = Path(tmp_root_str)

        for floor in DEMO_FLOORS:
            floor_input_dir = tmp_root / "inputs" / floor.floor_id
            floor_stage_dir = tmp_root / "stages" / floor.floor_id
            floor_input_dir.mkdir(parents=True, exist_ok=True)
            floor_stage_dir.mkdir(parents=True, exist_ok=True)

            existing_svg = public_demo_dir / floor.base_filename
            if existing_svg.is_file():
                shutil.copyfile(existing_svg, floor_input_dir / floor.base_filename)
            else:
                (floor_input_dir / floor.base_filename).write_text(
                    (
                        f'<svg xmlns="http://www.w3.org/2000/svg" '
                        f'viewBox="0 0 {DEMO_CANVAS_WIDTH} {DEMO_CANVAS_HEIGHT}" '
                        f'width="{DEMO_CANVAS_WIDTH}" height="{DEMO_CANVAS_HEIGHT}"/>\n'
                    ),
                    encoding="utf-8",
                )

            groups: list[dict[str, object]] = []
            for light in floor.lights:
                png_name = f"{light.id}.png"
                canvas = _render_full_canvas_glow(light)
                canvas.save(floor_input_dir / png_name, format="PNG")
                groups.append(
                    {
                        "id": light.id,
                        "name": light.label,
                        "entityId": light.entity_id,
                        "file": png_name,
                        "anchor": {"x": light.anchor_x, "y": light.anchor_y},
                    }
                )

            lights_json_path = floor_input_dir / "lights.json"
            lights_json_path.write_text(
                json.dumps(
                    {
                        "schemaVersion": 3,
                        "floorId": floor.floor_id,
                        "baseImage": floor.base_filename,
                        "resolution": {
                            "width": DEMO_CANVAS_WIDTH,
                            "height": DEMO_CANVAS_HEIGHT,
                        },
                        "groups": groups,
                    },
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )

            floor_input = load_floor_input(
                floor_input_dir,
                manifest_path=lights_json_path,
                floor_id_override=floor.floor_id,
                base_override=None,
                default_blend_mode="screen",
                entity_map={},
            )
            staged_result = stage_floor_assets(
                floor_input,
                floor_stage_dir,
                asset_prefix="demo/",
                quality=90,
                lossless=False,
                alpha_threshold=0,
                # Keep repo-checked SVG base filenames stable so demoConfigLoader/demoConfig tests stay matched.
                hash_svg_base=False,
            )
            validate_manifest_against_schema(staged_result.manifest, schema)

            for staged_file in staged_result.staged_files:
                if staged_file.suffix.lower() == ".webp":
                    staged_overlays[staged_file.name] = staged_file.read_bytes()

            staged_manifests[floor.manifest_filename] = (
                json.dumps(staged_result.manifest, indent=2) + "\n"
            ).encode("utf-8")

    # Commit atomically only after both floors pass validation
    public_demo_dir.mkdir(parents=True, exist_ok=True)
    manifests_dir.mkdir(parents=True, exist_ok=True)

    for existing_webp in public_demo_dir.glob("overlay-*.webp"):
        if existing_webp.name not in staged_overlays:
            existing_webp.unlink()

    for filename, payload in staged_overlays.items():
        write_file_atomic(public_demo_dir / filename, payload)

    for filename, payload in staged_manifests.items():
        write_file_atomic(manifests_dir / filename, payload)

    return {
        "overlays": sorted(staged_overlays.keys()),
        "manifests": sorted(staged_manifests.keys()),
    }
