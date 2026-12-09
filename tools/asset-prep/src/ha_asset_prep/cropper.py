"""Tight alpha bounding-box cropping and content-hashed WebP encoding."""
from __future__ import annotations

import hashlib
import io
import json
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image

from .importers import format_asset_ref, sanitize_file_slug
from .models import (
    AssetPrepReport,
    BaseImageReport,
    FloorPlanInput,
    OverlaySource,
    ProcessedOverlayReport,
    SkippedOverlayReport,
    StagedFloorResult,
)


def encode_webp_with_hash(
    image: Image.Image,
    *,
    quality: int,
    lossless: bool,
) -> tuple[bytes, str]:
    """Encode a Pillow image into WebP bytes and compute its 10-char SHA-256 hex prefix."""
    buf = io.BytesIO()
    image.save(buf, format="WEBP", quality=quality, lossless=lossless, method=4)
    webp_bytes = buf.getvalue()
    hash10 = hashlib.sha256(webp_bytes).hexdigest()[:10]
    return webp_bytes, hash10


def _stage_base_image(
    base_path: Path,
    staging_dir: Path,
    *,
    asset_prefix: str,
    quality: int,
    lossless: bool,
    hash_svg: bool = True,
) -> tuple[str, BaseImageReport, Path]:
    input_bytes = base_path.stat().st_size
    safe_slug = sanitize_file_slug(base_path.stem, fallback="base")

    if base_path.suffix.lower() == ".svg":
        svg_bytes = base_path.read_bytes()
        if hash_svg:
            hash10 = hashlib.sha256(svg_bytes).hexdigest()[:10]
            out_name = f"{safe_slug}.{hash10}.svg"
        else:
            out_name = f"{safe_slug}.svg"
        staged_path = staging_dir / out_name
        staged_path.write_bytes(svg_bytes)
        output_bytes = len(svg_bytes)
    else:
        with Image.open(base_path) as img:
            mode = "RGBA" if "A" in img.getbands() else "RGB"
            converted = img.convert(mode)
            webp_bytes, hash10 = encode_webp_with_hash(
                converted, quality=quality, lossless=lossless
            )
        out_name = f"{safe_slug}.{hash10}.webp"
        staged_path = staging_dir / out_name
        staged_path.write_bytes(webp_bytes)
        output_bytes = len(webp_bytes)

    ref = format_asset_ref(asset_prefix, out_name)
    report_entry: BaseImageReport = {
        "source": base_path.name,
        "output": ref,
        "inputBytes": input_bytes,
        "outputBytes": output_bytes,
    }
    return ref, report_entry, staged_path


@dataclass(frozen=True, slots=True)
class _ProcessedOverlayOutcome:
    manifest_entry: dict[str, Any]
    report_entry: ProcessedOverlayReport
    staged_path: Path


@dataclass(frozen=True, slots=True)
class _SkippedOverlayOutcome:
    report_entry: SkippedOverlayReport


def _stage_overlay(
    overlay: OverlaySource,
    staging_dir: Path,
    *,
    source_width: int,
    source_height: int,
    asset_prefix: str,
    quality: int,
    lossless: bool,
    alpha_threshold: int,
) -> _ProcessedOverlayOutcome | _SkippedOverlayOutcome:
    input_bytes = overlay.source_path.stat().st_size

    with Image.open(overlay.source_path) as img:
        rgba = img.convert("RGBA")
        alpha = rgba.getchannel("A")
        if alpha_threshold > 0:
            alpha_for_bbox = alpha.point(lambda a: a if a > alpha_threshold else 0)
        else:
            alpha_for_bbox = alpha
        bbox = alpha_for_bbox.getbbox()

        if bbox is None:
            return _SkippedOverlayOutcome(
                report_entry={
                    "id": overlay.id,
                    "entityId": overlay.entity_id,
                    "source": overlay.source_path.name,
                    "reason": "fully_transparent",
                }
            )

        left, upper, right, lower = bbox
        width = right - left
        height = lower - upper
        cropped = rgba.crop(bbox)
        webp_bytes, hash10 = encode_webp_with_hash(cropped, quality=quality, lossless=lossless)

    safe_slug = sanitize_file_slug(overlay.id, fallback="overlay")
    out_name = f"{safe_slug}.{hash10}.webp"
    staged_path = staging_dir / out_name
    staged_path.write_bytes(webp_bytes)

    ref = format_asset_ref(asset_prefix, out_name)
    manifest_overlay: dict[str, Any] = {
        "id": overlay.id,
        "entityId": overlay.entity_id,
        "image": ref,
        "cropX": left,
        "cropY": upper,
        "width": width,
        "height": height,
        "sourceWidth": source_width,
        "sourceHeight": source_height,
        "blendMode": overlay.blend_mode,
    }
    report_entry: ProcessedOverlayReport = {
        "id": overlay.id,
        "entityId": overlay.entity_id,
        "source": overlay.source_path.name,
        "output": ref,
        "cropX": left,
        "cropY": upper,
        "width": width,
        "height": height,
        "inputBytes": input_bytes,
        "outputBytes": len(webp_bytes),
        "bytesSaved": input_bytes - len(webp_bytes),
    }
    return _ProcessedOverlayOutcome(
        manifest_entry=manifest_overlay,
        report_entry=report_entry,
        staged_path=staged_path,
    )


def stage_floor_assets(
    floor_input: FloorPlanInput,
    staging_dir: Path,
    *,
    asset_prefix: str,
    quality: int,
    lossless: bool,
    alpha_threshold: int,
    hash_svg_base: bool = True,
) -> StagedFloorResult:
    """Process base and overlay images into staging_dir and build manifest + report."""
    base_ref, base_report, base_staged_path = _stage_base_image(
        floor_input.base_path,
        staging_dir,
        asset_prefix=asset_prefix,
        quality=quality,
        lossless=lossless,
        hash_svg=hash_svg_base,
    )

    staged_files: list[Path] = [base_staged_path]
    manifest_overlays: list[dict[str, Any]] = []
    processed_reports: list[ProcessedOverlayReport] = []
    skipped_reports: list[SkippedOverlayReport] = []
    total_in = 0
    total_out = 0

    for overlay in floor_input.overlays:
        outcome = _stage_overlay(
            overlay,
            staging_dir,
            source_width=floor_input.source_width,
            source_height=floor_input.source_height,
            asset_prefix=asset_prefix,
            quality=quality,
            lossless=lossless,
            alpha_threshold=alpha_threshold,
        )
        if isinstance(outcome, _SkippedOverlayOutcome):
            skipped_reports.append(outcome.report_entry)
            continue

        manifest_overlays.append(outcome.manifest_entry)
        processed_reports.append(outcome.report_entry)
        staged_files.append(outcome.staged_path)
        total_in += outcome.report_entry["inputBytes"]
        total_out += outcome.report_entry["outputBytes"]

    manifest: dict[str, object] = {
        "schemaVersion": 1,
        "floorId": floor_input.floor_id,
        "baseImage": base_ref,
        "sourceWidth": floor_input.source_width,
        "sourceHeight": floor_input.source_height,
        "overlays": manifest_overlays,
    }
    if floor_input.anchors:
        manifest["anchors"] = [anchor.to_manifest_dict() for anchor in floor_input.anchors]

    manifest_path = staging_dir / "floor-manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    staged_files.append(manifest_path)

    report: AssetPrepReport = {
        "floorId": floor_input.floor_id,
        "mode": floor_input.mode,
        "sourceWidth": floor_input.source_width,
        "sourceHeight": floor_input.source_height,
        "baseImage": base_report,
        "processedOverlays": processed_reports,
        "skippedOverlays": skipped_reports,
        "totals": {
            "inputOverlayBytes": total_in,
            "outputOverlayBytes": total_out,
            "bytesSaved": total_in - total_out,
        },
    }

    return StagedFloorResult(manifest=manifest, report=report, staged_files=staged_files)


def write_file_atomic(target: Path, data: bytes) -> None:
    """Atomically write bytes to target using a same-directory temp file and os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.chmod(tmp_path, 0o644)
        os.replace(tmp_path, target)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise
