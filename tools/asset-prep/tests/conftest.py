"""Shared pytest fixtures for programmatic RGBA test image generation."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, ImageDraw


@pytest.fixture
def repo_schema_path() -> Path:
    """Locate the canonical v1 floor manifest JSON schema in the repository."""
    path = Path(__file__).resolve().parents[3] / "frontend" / "schemas" / "floor-manifest.v1.schema.json"
    assert path.is_file(), f"Missing canonical schema at {path}"
    return path


def create_rgba_rect_image(
    path: Path,
    size: tuple[int, int],
    *,
    rects: list[tuple[tuple[int, int, int, int], tuple[int, int, int, int]]] | None = None,
    fill: tuple[int, int, int, int] = (0, 0, 0, 0),
    image_format: str | None = None,
) -> Path:
    """Create a synthetic RGBA image with optional filled rectangles."""
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGBA", size, fill)
    if rects:
        draw = ImageDraw.Draw(img)
        for box, color in rects:
            # PIL rectangle end coordinates are inclusive, so subtract 1 on right/bottom
            left, top, right, bottom = box
            draw.rectangle([left, top, right - 1, bottom - 1], fill=color)
    save_kwargs: dict[str, Any] = {}
    fmt = image_format or ("WEBP" if path.suffix.lower() == ".webp" else "PNG")
    if fmt == "WEBP":
        save_kwargs["lossless"] = True
    img.save(path, format=fmt, **save_kwargs)
    return path


def create_svg_file(path: Path, width: int = 1600, height: int = 1000, label: str = "demo") -> Path:
    """Create a minimal synthetic floorplan SVG."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
            f'width="{width}" height="{height}">\n'
            f'  <rect width="{width}" height="{height}" fill="#1e293b" data-label="{label}" />\n'
            "</svg>\n"
        ),
        encoding="utf-8",
    )
    return path


def write_json(path: Path, payload: Any) -> Path:
    """Write formatted JSON to disk."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return path
