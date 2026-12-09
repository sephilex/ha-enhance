export const MIN_ZOOM_SCALE = 1;
export const MAX_ZOOM_SCALE = 3.5;
export const DRAG_THRESHOLD_PX = 8;
export const DOUBLE_TAP_DELAY_MS = 300;

export interface Point {
  x: number;
  y: number;
}

export interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportTransform {
  scale: number;
  x: number;
  y: number;
}

export const DEFAULT_VIEWPORT_TRANSFORM: ViewportTransform = {
  scale: 1,
  x: 0,
  y: 0,
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Clamp viewport zoom scale to [MIN_ZOOM_SCALE, MAX_ZOOM_SCALE].
 */
export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) {
    return MIN_ZOOM_SCALE;
  }
  return Math.min(MAX_ZOOM_SCALE, Math.max(MIN_ZOOM_SCALE, scale));
}

/**
 * Clamp pan offsets within stage bounds for transformOrigin "0 0".
 */
export function clampPan(
  x: number,
  y: number,
  scale: number,
  boundsWidth: number,
  boundsHeight: number,
): Point {
  if (
    !Number.isFinite(scale) ||
    scale <= 1 ||
    !Number.isFinite(boundsWidth) ||
    !Number.isFinite(boundsHeight) ||
    boundsWidth <= 0 ||
    boundsHeight <= 0
  ) {
    return { x: 0, y: 0 };
  }

  const minX = boundsWidth * (1 - scale);
  const minY = boundsHeight * (1 - scale);
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;

  return {
    x: normalizeZero(Math.min(0, Math.max(minX, safeX))),
    y: normalizeZero(Math.min(0, Math.max(minY, safeY))),
  };
}

/**
 * Compute Euclidean distance between two pointer coordinates.
 */
export function distanceBetween(p1: Point, p2: Point): number {
  return Math.hypot(p2.x - p1.x, p2.y - p1.y);
}

/**
 * Compute midpoint between two pointer coordinates.
 */
export function midpointBetween(p1: Point, p2: Point): Point {
  return {
    x: (p1.x + p2.x) / 2,
    y: (p1.y + p2.y) / 2,
  };
}

/**
 * Zoom around a pair of previous/next client focal points while clamping scale and pan.
 */
export function zoomAroundFocalPoint(params: {
  transform: ViewportTransform;
  nextScale: number;
  prevFocalClient: Point;
  nextFocalClient: Point;
  stageRect: StageRect;
}): ViewportTransform {
  const { transform, nextScale, prevFocalClient, nextFocalClient, stageRect } = params;
  const clampedScale = clampScale(nextScale);
  const prevScale = transform.scale > 0 && Number.isFinite(transform.scale) ? transform.scale : 1;

  const prevLocalX = prevFocalClient.x - stageRect.left;
  const prevLocalY = prevFocalClient.y - stageRect.top;
  const nextLocalX = nextFocalClient.x - stageRect.left;
  const nextLocalY = nextFocalClient.y - stageRect.top;

  const contentX = (prevLocalX - transform.x) / prevScale;
  const contentY = (prevLocalY - transform.y) / prevScale;

  const rawX = nextLocalX - contentX * clampedScale;
  const rawY = nextLocalY - contentY * clampedScale;
  const clamped = clampPan(rawX, rawY, clampedScale, stageRect.width, stageRect.height);

  return {
    scale: clampedScale,
    x: clamped.x,
    y: clamped.y,
  };
}

export interface ComputePinchTransformParams {
  transform: ViewportTransform;
  prevDistance: number;
  nextDistance: number;
  prevMidpoint: Point;
  nextMidpoint: Point;
  stageRect: StageRect;
}

/**
 * Compute focal-point preserving zoom and bounded pan for a two-pointer pinch step.
 */
export function computePinchTransform(params: ComputePinchTransformParams): ViewportTransform {
  const { transform, prevDistance, nextDistance, prevMidpoint, nextMidpoint, stageRect } = params;
  if (
    !Number.isFinite(prevDistance) ||
    !Number.isFinite(nextDistance) ||
    prevDistance <= 0 ||
    nextDistance <= 0
  ) {
    return transform;
  }

  return zoomAroundFocalPoint({
    transform,
    nextScale: transform.scale * (nextDistance / prevDistance),
    prevFocalClient: prevMidpoint,
    nextFocalClient: nextMidpoint,
    stageRect,
  });
}

export interface ComputePanTransformParams {
  transform: ViewportTransform;
  deltaX: number;
  deltaY: number;
  boundsWidth: number;
  boundsHeight: number;
}

/**
 * Compute bounded single-finger pan transform for the current zoom scale.
 */
export function computePanTransform(params: ComputePanTransformParams): ViewportTransform {
  const { transform, deltaX, deltaY, boundsWidth, boundsHeight } = params;
  const clamped = clampPan(
    transform.x + deltaX,
    transform.y + deltaY,
    transform.scale,
    boundsWidth,
    boundsHeight,
  );
  return {
    scale: transform.scale,
    x: clamped.x,
    y: clamped.y,
  };
}
