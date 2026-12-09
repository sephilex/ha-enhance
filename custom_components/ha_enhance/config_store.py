"""External configuration loader with strong ETag generation for hot-reload."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
import hashlib
import json
import logging
from pathlib import Path
from typing import Any

import yaml

from .path_guard import (
    AssetNotFoundError,
    ExternalRootMissingError,
    PathTraversalError,
    UnreadablePathError,
    resolve_safe_file,
)

_LOGGER = logging.getLogger(__name__)

CONFIG_CANDIDATES: tuple[tuple[str, str], ...] = (
    ("config.yaml", "yaml"),
    ("config.yml", "yaml"),
    ("config.json", "json"),
)


class ConfigLoadError(Exception):
    """Structured error raised when external configuration cannot be loaded."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        detail: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.detail = detail


@dataclass(frozen=True, slots=True)
class LoadedConfig:
    """Serialized JSON payload and strong ETag for loaded external configuration."""

    json_text: str
    etag: str
    source_file: str


def _json_default(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    raise TypeError(f"Unsupported value type in config: {type(value).__name__}")


def _parse_config_bytes(raw_bytes: bytes, fmt: str, filename: str) -> dict[str, Any]:
    try:
        text = raw_bytes.decode("utf-8")
    except UnicodeDecodeError as err:
        raise ConfigLoadError(
            422,
            "config_parse_error",
            f"Invalid UTF-8 encoding in {filename}",
            str(err),
        ) from err

    try:
        parsed = yaml.safe_load(text) if fmt == "yaml" else json.loads(text)
    except (yaml.YAMLError, json.JSONDecodeError) as err:
        raise ConfigLoadError(
            422,
            "config_parse_error",
            f"Failed to parse {filename}",
            str(err),
        ) from err

    if not isinstance(parsed, dict):
        raise ConfigLoadError(
            422,
            "config_invalid_format",
            f"Configuration root in {filename} must be a mapping/object",
        )
    return parsed


def load_external_config(external_root: Path) -> LoadedConfig:
    """Load config.yaml, config.yml, or config.json freshly from ``external_root``."""
    resolved_path: Path | None = None
    selected_fmt = "yaml"
    selected_name = "config.yaml"

    for filename, fmt in CONFIG_CANDIDATES:
        try:
            resolved_path = resolve_safe_file(external_root, filename)
            selected_fmt = fmt
            selected_name = filename
            break
        except ExternalRootMissingError as err:
            raise ConfigLoadError(
                404,
                "config_dir_missing",
                "External configuration directory does not exist",
                "Verify ha_enhance config_dir exists and is a directory.",
            ) from err
        except UnreadablePathError as err:
            raise ConfigLoadError(
                403,
                "config_unreadable",
                "External configuration directory or file is not readable",
                "Check filesystem permissions for the configured ha_enhance directory.",
            ) from err
        except PathTraversalError as err:
            _LOGGER.warning("Forbidden config path %s inside %s", filename, external_root)
            raise ConfigLoadError(
                403,
                "config_path_forbidden",
                f"Configuration file path escapes configured directory: {filename}",
            ) from err
        except AssetNotFoundError:
            continue

    if resolved_path is None:
        _LOGGER.warning("No config file found in %s", external_root)
        raise ConfigLoadError(
            404,
            "config_file_missing",
            "No config.yaml, config.yml, or config.json found in configured directory",
            "Add config.yaml, config.yml, or config.json to your ha_enhance config directory.",
        )

    try:
        raw_bytes = resolved_path.read_bytes()
    except PermissionError as err:
        _LOGGER.warning("Permission denied reading config file %s", resolved_path)
        raise ConfigLoadError(
            403,
            "config_unreadable",
            f"Unable to read {selected_name} due to permissions",
            "Check file read permissions on the configuration file.",
        ) from err
    except OSError as err:
        _LOGGER.warning("Failed reading config file %s: %s", resolved_path, err)
        raise ConfigLoadError(
            404,
            "config_file_missing",
            f"Unable to read {selected_name}",
        ) from err

    parsed = _parse_config_bytes(raw_bytes, selected_fmt, selected_name)

    try:
        json_text = json.dumps(
            parsed,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
            default=_json_default,
        )
    except (TypeError, ValueError) as err:
        raise ConfigLoadError(
            422,
            "config_invalid_format",
            f"Configuration in {selected_name} contains non-JSON-serializable values",
            str(err),
        ) from err

    digest = hashlib.sha256(json_text.encode("utf-8")).hexdigest()
    return LoadedConfig(
        json_text=json_text,
        etag=f'"{digest}"',
        source_file=selected_name,
    )
