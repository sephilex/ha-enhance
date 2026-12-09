"""Path validation and containment guard for external assets and static bundles."""

from __future__ import annotations

from pathlib import Path
import re
from urllib.parse import unquote

_FORBIDDEN_ENCODED_RE = re.compile(r"%(?:00|2e|5c)", re.IGNORECASE)
_MAX_DECODE_PASSES = 8


class PathGuardError(Exception):
    """Base error raised by path validation."""


class PathTraversalError(PathGuardError):
    """Raised when a path attempts traversal, encoding evasion, or symlink escape."""


class ExternalRootMissingError(PathGuardError):
    """Raised when the configured external directory does not exist."""


class AssetNotFoundError(PathGuardError):
    """Raised when a validated path inside root does not resolve to an existing file."""


def _extract_raw_relative(raw_request_path: str, route_prefix: str | None) -> str:
    path_only = raw_request_path.split("?", 1)[0].split("#", 1)[0]
    if route_prefix:
        if not path_only.startswith(route_prefix):
            raise PathTraversalError("Request path does not match expected prefix")
        return path_only[len(route_prefix) :]
    return path_only


def _validate_candidate_string(candidate: str) -> tuple[str, ...]:
    if not candidate:
        raise PathTraversalError("Empty asset path is forbidden")

    current = candidate
    first_parts: tuple[str, ...] | None = None
    for _ in range(_MAX_DECODE_PASSES):
        if "\x00" in current or "\\" in current or ":" in current:
            raise PathTraversalError("Forbidden character in path")
        if _FORBIDDEN_ENCODED_RE.search(current):
            raise PathTraversalError("Forbidden percent-encoded sequence in path")
        if current.startswith("/"):
            raise PathTraversalError("Absolute path is forbidden")

        parts = tuple(current.split("/"))
        if any(part in ("", ".", "..") for part in parts):
            raise PathTraversalError("Path traversal or empty segment is forbidden")
        if first_parts is None:
            first_parts = parts

        decoded = unquote(current)
        if decoded == current:
            return first_parts
        current = decoded

    raise PathTraversalError("Excessive percent-encoding in path")


def validate_relative_path(
    rel_path: str,
    *,
    raw_request_path: str | None = None,
    route_prefix: str | None = None,
) -> tuple[str, ...]:
    """Validate relative path syntax and reject traversal before normalization."""
    if not isinstance(rel_path, str):
        raise PathTraversalError("Asset path must be a string")

    if raw_request_path is not None:
        raw_rel = _extract_raw_relative(raw_request_path, route_prefix)
        _validate_candidate_string(raw_rel)

    return _validate_candidate_string(rel_path)


def _check_containment(external_root: Path, real_root: Path, parts: tuple[str, ...]) -> Path:
    current = external_root
    for part in parts:
        current = current / part
        try:
            resolved_step = current.resolve(strict=False)
        except OSError as err:
            raise PathTraversalError("Failed to resolve path safely") from err
        if not resolved_step.is_relative_to(real_root) or resolved_step == real_root:
            raise PathTraversalError("Resolved path escapes external root")
    return current.resolve(strict=False)


def validate_safe_containment(
    external_root: Path,
    rel_path: str,
    *,
    raw_request_path: str | None = None,
    route_prefix: str | None = None,
) -> Path:
    """Validate path syntax and verify any existing symlinks stay inside ``external_root``."""
    parts = validate_relative_path(
        rel_path,
        raw_request_path=raw_request_path,
        route_prefix=route_prefix,
    )
    candidate = external_root.joinpath(*parts)

    try:
        real_root = external_root.resolve(strict=True)
    except OSError:
        return candidate

    if not real_root.is_dir():
        return candidate

    return _check_containment(external_root, real_root, parts)


def resolve_safe_file(
    external_root: Path,
    rel_path: str,
    *,
    raw_request_path: str | None = None,
    route_prefix: str | None = None,
) -> Path:
    """Resolve ``rel_path`` safely inside ``external_root`` or raise a typed guard error."""
    parts = validate_relative_path(
        rel_path,
        raw_request_path=raw_request_path,
        route_prefix=route_prefix,
    )

    try:
        real_root = external_root.resolve(strict=True)
    except OSError as err:
        raise ExternalRootMissingError(f"External directory missing: {external_root}") from err

    if not real_root.is_dir():
        raise ExternalRootMissingError(f"External root is not a directory: {external_root}")

    resolved = _check_containment(external_root, real_root, parts)

    try:
        is_regular_file = resolved.is_file()
    except OSError as err:
        raise AssetNotFoundError(f"Asset unavailable: {rel_path}") from err

    if not is_regular_file:
        raise AssetNotFoundError(f"Asset not found: {rel_path}")

    return resolved
