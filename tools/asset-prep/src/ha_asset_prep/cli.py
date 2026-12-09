"""CLI entrypoint and atomic staging orchestration for ha-asset-prep."""
from __future__ import annotations

import argparse
import json
import sys
import tempfile
from collections.abc import Sequence
from pathlib import Path

from .cropper import stage_floor_assets, write_file_atomic
from .demo_assets import generate_demo_assets
from .importers import load_floor_input
from .models import BLEND_MODES, AssetPrepError, PrepareOptions
from .validator import (
    load_entity_map,
    resolve_schema,
    validate_manifest_against_schema,
    validate_prepare_options,
)


def run_prepare(options: PrepareOptions) -> int:
    """Validate, stage, schema-check, and atomically publish a single floor bundle."""
    validate_prepare_options(options)
    schema = resolve_schema(options.schema_path)
    entity_map = load_entity_map(options.entity_map_path)

    floor_input = load_floor_input(
        options.input_dir,
        manifest_path=options.manifest_path,
        floor_id_override=options.floor_id,
        base_override=options.base_override,
        default_blend_mode=options.blend_mode,
        entity_map=entity_map,
    )

    with tempfile.TemporaryDirectory(prefix="ha-asset-prep-") as stage_dir_str:
        stage_dir = Path(stage_dir_str)
        staged = stage_floor_assets(
            floor_input,
            stage_dir,
            asset_prefix=options.asset_prefix,
            quality=options.quality,
            lossless=options.lossless,
            alpha_threshold=options.alpha_threshold,
        )
        validate_manifest_against_schema(staged.manifest, schema)

        for skipped in staged.report["skippedOverlays"]:  # type: ignore[index]
            print(
                f"Warning: skipped fully transparent overlay '{skipped['id']}' ({skipped['source']})",
                file=sys.stderr,
            )

        staged_payloads = [(path.name, path.read_bytes()) for path in staged.staged_files]
        report_payload: bytes | None = None
        if options.report_path is not None:
            report_data = dict(staged.report)
            report_data["manifestPath"] = str(options.output_dir / "floor-manifest.json")
            report_payload = (json.dumps(report_data, indent=2) + "\n").encode("utf-8")

    # Commit outputs only after all staging & schema checks pass
    options.output_dir.mkdir(parents=True, exist_ok=True)
    for filename, payload in staged_payloads:
        write_file_atomic(options.output_dir / filename, payload)

    if options.report_path is not None and report_payload is not None:
        write_file_atomic(options.report_path, report_payload)

    return 0


def build_parser() -> argparse.ArgumentParser:
    """Create the argument parser for `ha-asset-prep`."""
    parser = argparse.ArgumentParser(
        prog="ha-asset-prep",
        description="Offline 2D floorplan asset preprocessor for HA Enhance.",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    prep = subparsers.add_parser(
        "prepare",
        help="Tight-crop, content-hash, and generate floor-manifest.json for a floor folder.",
    )
    prep.add_argument("--input", required=True, type=Path, help="Input floor artwork directory.")
    prep.add_argument("--output", required=True, type=Path, help="Output directory for hashed assets.")
    prep.add_argument("--floor-id", default=None, help="Override inferred floorId.")
    prep.add_argument("--base", default=None, help="Override base image filename relative to --input.")
    prep.add_argument("--manifest", default=None, type=Path, help="Explicit path to lights.json.")
    prep.add_argument("--entity-map", default=None, type=Path, help="JSON map overriding entityId.")
    prep.add_argument("--asset-prefix", default="", help="Prefix prepended to manifest image paths.")
    prep.add_argument(
        "--blend-mode",
        default="screen",
        choices=BLEND_MODES,
        help="Default CSS mix-blend-mode for overlays (default: screen).",
    )
    prep.add_argument("--quality", type=int, default=90, help="WebP quality 1-100 (default: 90).")
    prep.add_argument("--lossless", action="store_true", help="Encode WebP images losslessly.")
    prep.add_argument(
        "--alpha-threshold",
        type=int,
        default=0,
        help="Alpha threshold 0-254 for tight bbox calculation (default: 0).",
    )
    prep.add_argument("--schema", default=None, type=Path, help="Explicit path to floor-manifest.v1.schema.json.")
    prep.add_argument("--report", default=None, type=Path, help="Optional JSON report output path.")

    demo = subparsers.add_parser(
        "generate-demo",
        help="Generate sanitized demo glow WebPs and ground/upper floor manifests.",
    )
    demo.add_argument(
        "--public-demo-dir",
        required=True,
        type=Path,
        help="Destination directory for demo overlay-*.webp files.",
    )
    demo.add_argument(
        "--manifests-dir",
        required=True,
        type=Path,
        help="Destination directory for ground.manifest.json and upper.manifest.json.",
    )
    demo.add_argument("--schema", default=None, type=Path, help="Explicit path to floor-manifest.v1.schema.json.")

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """CLI entrypoint returning process exit status."""
    parser = build_parser()
    try:
        args = parser.parse_args(list(argv) if argv is not None else None)
    except SystemExit as exc:
        return int(exc.code) if isinstance(exc.code, int) else 2

    try:
        if args.command == "prepare":
            options = PrepareOptions(
                input_dir=args.input,
                output_dir=args.output,
                floor_id=args.floor_id,
                base_override=args.base,
                manifest_path=args.manifest,
                entity_map_path=args.entity_map,
                asset_prefix=args.asset_prefix,
                blend_mode=args.blend_mode,
                quality=args.quality,
                lossless=args.lossless,
                alpha_threshold=args.alpha_threshold,
                schema_path=args.schema,
                report_path=args.report,
            )
            return run_prepare(options)

        if args.command == "generate-demo":
            generate_demo_assets(
                public_demo_dir=args.public_demo_dir,
                manifests_dir=args.manifests_dir,
                schema_path=args.schema,
            )
            return 0
    except AssetPrepError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    return 2
