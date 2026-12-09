"""Domain dataclasses, constants, and errors for ha_asset_prep."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, TypedDict

BLEND_MODES: tuple[str, ...] = ("screen", "lighten", "plus-lighter", "normal")
RASTER_OVERLAY_EXTENSIONS: tuple[str, ...] = (".png", ".webp")
RASTER_BASE_EXTENSIONS: tuple[str, ...] = (".png", ".webp", ".jpg", ".jpeg")
BASE_EXTENSIONS: tuple[str, ...] = (".webp", ".png", ".svg", ".jpg", ".jpeg")


class AssetPrepError(Exception):
    """Actionable validation or I/O error raised before touching output paths."""


@dataclass(frozen=True, slots=True)
class AnchorSpec:
    """Normalized [0, 1] entity pin anchor preserved from lights.json."""

    id: str
    x: float
    y: float
    entity_id: str | None = None
    label: str | None = None

    def to_manifest_dict(self) -> dict[str, object]:
        payload: dict[str, object] = {
            "id": self.id,
            "x": self.x,
            "y": self.y,
        }
        if self.entity_id is not None:
            payload["entityId"] = self.entity_id
        if self.label is not None:
            payload["label"] = self.label
        return payload


@dataclass(frozen=True, slots=True)
class OverlaySource:
    """Validated overlay image ready for tight-cropping and content hashing."""

    id: str
    source_path: Path
    entity_id: str
    blend_mode: str
    label: str | None = None


@dataclass(frozen=True, slots=True)
class FloorPlanInput:
    """Normalized pre-flight validated floor input ready for staging."""

    mode: Literal["lights-json", "folder"]
    floor_id: str
    base_path: Path
    source_width: int
    source_height: int
    overlays: list[OverlaySource] = field(default_factory=list)
    anchors: list[AnchorSpec] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class PrepareOptions:
    """Validated CLI options for `ha-asset-prep prepare`."""

    input_dir: Path
    output_dir: Path
    floor_id: str | None = None
    base_override: str | None = None
    manifest_path: Path | None = None
    entity_map_path: Path | None = None
    asset_prefix: str = ""
    blend_mode: str = "screen"
    quality: int = 90
    lossless: bool = False
    alpha_threshold: int = 0
    schema_path: Path | None = None
    report_path: Path | None = None


class BaseImageReport(TypedDict):
    source: str
    output: str
    inputBytes: int
    outputBytes: int


class ProcessedOverlayReport(TypedDict):
    id: str
    entityId: str
    source: str
    output: str
    cropX: int
    cropY: int
    width: int
    height: int
    inputBytes: int
    outputBytes: int
    bytesSaved: int


class SkippedOverlayReport(TypedDict):
    id: str
    entityId: str
    source: str
    reason: str


class ReportTotals(TypedDict):
    inputOverlayBytes: int
    outputOverlayBytes: int
    bytesSaved: int


class AssetPrepReport(TypedDict):
    floorId: str
    mode: Literal["lights-json", "folder"]
    sourceWidth: int
    sourceHeight: int
    baseImage: BaseImageReport
    processedOverlays: list[ProcessedOverlayReport]
    skippedOverlays: list[SkippedOverlayReport]
    totals: ReportTotals


@dataclass(frozen=True, slots=True)
class StagedFloorResult:
    """In-stage result containing manifest, report, and staged output filenames."""

    manifest: dict[str, object]
    report: AssetPrepReport
    staged_files: list[Path]
