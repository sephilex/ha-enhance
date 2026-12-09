"""Schema discovery, pre-flight path containment, and JSON validation."""
from __future__ import annotations

import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

import jsonschema

from .models import BLEND_MODES, AssetPrepError, PrepareOptions

# Bundled fallback schema matching frontend/schemas/floor-manifest.v1.schema.json
# when ha-asset-prep is executed outside the repository tree.
EMBEDDED_FLOOR_MANIFEST_V1_SCHEMA: dict[str, Any] = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
        "schemaVersion": {"type": "number", "const": 1},
        "floorId": {"type": "string", "minLength": 1},
        "baseImage": {"type": "string", "minLength": 1},
        "sourceWidth": {"type": "number", "exclusiveMinimum": 0},
        "sourceHeight": {"type": "number", "exclusiveMinimum": 0},
        "overlays": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "minLength": 1},
                    "entityId": {"type": "string", "minLength": 1},
                    "image": {"type": "string", "minLength": 1},
                    "cropX": {"type": "number", "minimum": 0},
                    "cropY": {"type": "number", "minimum": 0},
                    "width": {"type": "number", "exclusiveMinimum": 0},
                    "height": {"type": "number", "exclusiveMinimum": 0},
                    "sourceWidth": {"type": "number", "exclusiveMinimum": 0},
                    "sourceHeight": {"type": "number", "exclusiveMinimum": 0},
                    "blendMode": {"type": "string", "enum": list(BLEND_MODES)},
                },
                "required": [
                    "id",
                    "entityId",
                    "image",
                    "cropX",
                    "cropY",
                    "width",
                    "height",
                    "sourceWidth",
                    "sourceHeight",
                ],
                "additionalProperties": False,
            },
        },
        "anchors": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string", "minLength": 1},
                    "entityId": {"type": "string", "minLength": 1},
                    "label": {"type": "string", "minLength": 1},
                    "x": {"type": "number", "minimum": 0, "maximum": 1},
                    "y": {"type": "number", "minimum": 0, "maximum": 1},
                },
                "required": ["id", "x", "y"],
                "additionalProperties": False,
            },
        },
    },
    "required": [
        "schemaVersion",
        "floorId",
        "baseImage",
        "sourceWidth",
        "sourceHeight",
        "overlays",
    ],
    "additionalProperties": False,
}


def find_repo_schema_path() -> Path | None:
    """Locate frontend/schemas/floor-manifest.v1.schema.json when inside the repo."""
    candidates: list[Path] = []
    for anchor in (Path(__file__).resolve(), Path.cwd().resolve()):
        for parent in (anchor, *anchor.parents):
            candidate = parent / "frontend" / "schemas" / "floor-manifest.v1.schema.json"
            if candidate not in candidates:
                candidates.append(candidate)
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def resolve_schema(schema_path: Path | None) -> dict[str, Any]:
    """Load and validate the target JSON Schema (explicit path, repo schema, or fallback)."""
    target = schema_path
    if target is not None:
        if not target.is_file():
            raise AssetPrepError(f"Schema file not found: {target}")
        try:
            schema = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise AssetPrepError(f"Invalid schema JSON at {target}: {exc}") from exc
    else:
        discovered = find_repo_schema_path()
        if discovered is not None:
            try:
                schema = json.loads(discovered.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError) as exc:
                raise AssetPrepError(f"Invalid repository schema JSON at {discovered}: {exc}") from exc
        else:
            schema = EMBEDDED_FLOOR_MANIFEST_V1_SCHEMA

    if not isinstance(schema, dict):
        raise AssetPrepError("Floor manifest schema must be a JSON object")
    try:
        jsonschema.Draft202012Validator.check_schema(schema)
    except jsonschema.SchemaError as exc:
        raise AssetPrepError(f"Invalid JSON Schema definition: {exc.message}") from exc
    return schema


def validate_manifest_against_schema(manifest: dict[str, Any], schema: dict[str, Any]) -> None:
    """Validate generated floor manifest dict against floor-manifest.v1.schema.json."""
    validator = jsonschema.Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(manifest), key=lambda err: list(err.path))
    if errors:
        first = errors[0]
        location = ".".join(str(part) for part in first.path) or "<root>"
        raise AssetPrepError(f"Generated manifest failed schema validation at {location}: {first.message}")


def validate_prepare_options(options: PrepareOptions) -> None:
    """Validate CLI parameters prior to reading or processing assets."""
    if not options.input_dir.exists() or not options.input_dir.is_dir():
        raise AssetPrepError(f"Input directory not found or not a directory: {options.input_dir}")
    if options.blend_mode not in BLEND_MODES:
        raise AssetPrepError(
            f"Invalid blend mode '{options.blend_mode}'; expected one of {', '.join(BLEND_MODES)}"
        )
    if not 1 <= options.quality <= 100:
        raise AssetPrepError(f"Quality must be between 1 and 100 (got {options.quality})")
    if not 0 <= options.alpha_threshold <= 254:
        raise AssetPrepError(
            f"Alpha threshold must be between 0 and 254 (got {options.alpha_threshold})"
        )
    if options.manifest_path is not None and not options.manifest_path.is_file():
        raise AssetPrepError(f"Manifest file not found: {options.manifest_path}")
    if options.floor_id is not None and not options.floor_id.strip():
        raise AssetPrepError("--floor-id must not be empty")


def resolve_safe_input_path(
    input_dir: Path,
    raw_path: object,
    *,
    field_name: str,
    must_exist: bool = True,
) -> Path:
    """Ensure a manifest or CLI path is relative and strictly contained inside input_dir."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise AssetPrepError(f"{field_name} must be a non-empty relative path string")
    if "\x00" in raw_path:
        raise AssetPrepError(f"{field_name} contains invalid null byte")

    normalized_raw = raw_path.strip()
    if (
        Path(normalized_raw).is_absolute()
        or PurePosixPath(normalized_raw).is_absolute()
        or PureWindowsPath(normalized_raw).is_absolute()
        or normalized_raw.startswith("\\")
    ):
        raise AssetPrepError(
            f"{field_name} must be a relative path inside input directory (got '{raw_path}')"
        )

    input_root = input_dir.resolve()
    lexical_norm = Path(os.path.normpath(str(input_root / normalized_raw)))
    if not lexical_norm.is_relative_to(input_root) or lexical_norm == input_root:
        raise AssetPrepError(
            f"{field_name} escapes input directory '{input_dir}': '{raw_path}'"
        )

    candidate = input_root / normalized_raw
    if must_exist and not candidate.exists():
        raise AssetPrepError(f"Referenced file for {field_name} not found: {raw_path}")

    resolved = candidate.resolve()
    if not resolved.is_relative_to(input_root) or resolved == input_root:
        raise AssetPrepError(
            f"{field_name} escapes input directory via symlink or traversal: '{raw_path}'"
        )
    if must_exist and not resolved.is_file():
        raise AssetPrepError(f"Referenced path for {field_name} is not a file: {raw_path}")
    return resolved


def load_entity_map(entity_map_path: Path | None) -> dict[str, str]:
    """Load and validate optional --entity-map JSON lookup table."""
    if entity_map_path is None:
        return {}
    if not entity_map_path.is_file():
        raise AssetPrepError(f"Entity map file not found: {entity_map_path}")
    try:
        raw = json.loads(entity_map_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AssetPrepError(f"Invalid entity map JSON at {entity_map_path}: {exc}") from exc

    if not isinstance(raw, dict):
        raise AssetPrepError(f"Entity map at {entity_map_path} must be a JSON object")

    cleaned: dict[str, str] = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not key.strip():
            raise AssetPrepError(f"Entity map contains invalid empty key: {key!r}")
        if not isinstance(value, str) or not value.strip():
            raise AssetPrepError(f"Entity map value for '{key}' must be a non-empty string")
        cleaned[key.strip()] = value.strip()
    return cleaned
