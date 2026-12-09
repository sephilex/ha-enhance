import type { HaEntityState } from "../contracts";
import type { FloorOverlay, OverlayBlendMode } from "../schema/dashboardConfig";

export interface OverlayPlacement {
  left: string;
  top: string;
  width: string;
  height: string;
}

export interface FloorSourceDimensions {
  sourceWidth: number;
  sourceHeight: number;
}

const VALID_BLEND_MODES = new Set<OverlayBlendMode>([
  "screen",
  "lighten",
  "plus-lighter",
  "normal",
]);

function resolveDimension(primary: number, fallback?: number): number {
  if (typeof primary === "number" && Number.isFinite(primary) && primary > 0) {
    return primary;
  }
  if (typeof fallback === "number" && Number.isFinite(fallback) && fallback > 0) {
    return fallback;
  }
  return 0;
}

/**
 * Compute CSS percentage placement for a cropped overlay relative to its floor base image.
 */
export function computeOverlayPlacement(
  overlay: FloorOverlay,
  floorSource?: FloorSourceDimensions,
): OverlayPlacement {
  const srcW = resolveDimension(overlay.sourceWidth, floorSource?.sourceWidth);
  const srcH = resolveDimension(overlay.sourceHeight, floorSource?.sourceHeight);

  if (srcW <= 0 || srcH <= 0) {
    return {
      left: "0%",
      top: "0%",
      width: "0%",
      height: "0%",
    };
  }

  return {
    left: `${(overlay.cropX / srcW) * 100}%`,
    top: `${(overlay.cropY / srcH) * 100}%`,
    width: `${(overlay.width / srcW) * 100}%`,
    height: `${(overlay.height / srcH) * 100}%`,
  };
}

/**
 * Resolve the CSS mix-blend-mode for a floor light overlay, defaulting to "screen".
 */
export function resolveOverlayBlendMode(overlay: FloorOverlay): OverlayBlendMode {
  if (overlay.blendMode && VALID_BLEND_MODES.has(overlay.blendMode)) {
    return overlay.blendMode;
  }
  return "screen";
}

/**
 * Compute normalized overlay opacity (0..1) from an entity's live HA state and brightness.
 */
export function computeOverlayOpacity(haState: HaEntityState | undefined): number {
  if (haState?.state !== "on") {
    return 0;
  }
  const brightness = haState.attributes?.brightness;
  if (typeof brightness === "number" && Number.isFinite(brightness)) {
    return Math.round(Math.min(1, Math.max(0, brightness / 255)) * 1000) / 1000;
  }
  return 1;
}
