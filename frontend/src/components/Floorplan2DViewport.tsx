import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { HaEntityState, ViewportSlotProps } from "../contracts";
import { getEntityHealthStatus, type EntityHealthStatus } from "../diagnostics/missingEntities";
import { formatPinWarningBadge, getDiagnosticsMessages } from "../i18n/messages";
import type { EntityBinding, FloorV2dConfig } from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import { isEntityActiveState } from "../state/entityHelpers";
import {
  computeOverlayOpacity,
  computeOverlayPlacement,
  resolveOverlayBlendMode,
} from "./floorplanOverlayGeometry";
import {
  DEFAULT_VIEWPORT_TRANSFORM,
  DOUBLE_TAP_DELAY_MS,
  DRAG_THRESHOLD_PX,
  MAX_ZOOM_SCALE,
  MIN_ZOOM_SCALE,
  type Point,
  type StageRect,
  type ViewportTransform,
  computePanTransform,
  computePinchTransform,
  distanceBetween,
  midpointBetween,
  zoomAroundFocalPoint,
} from "./viewportGestures";
import styles from "./Floorplan2DViewport.module.css";

const ZOOM_STEP = 0.5;
const DOUBLE_TAP_MAX_DRIFT_PX = 48;
const MAX_ASSET_SIGN_RETRIES = 2;
export const LONG_PRESS_DELAY_MS = 450;

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, input, [role='button']") !== null;
}

function readStageRect(stageEl: HTMLElement | null, floorV2d: FloorV2dConfig): StageRect {
  const rect = stageEl?.getBoundingClientRect();
  if (rect && rect.width > 0 && rect.height > 0) {
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }
  return {
    left: 0,
    top: 0,
    width: floorV2d.sourceWidth,
    height: floorV2d.sourceHeight,
  };
}

function formatPinState(entity: EntityBinding, haState: HaEntityState | undefined): string {
  if (!haState) {
    return "unavailable";
  }
  if (entity.kind === "climate") {
    const temp = haState.attributes.current_temperature;
    return typeof temp === "number" ? `${temp}°C` : haState.state;
  }
  if (entity.kind === "cover") {
    const pos = haState.attributes.current_position;
    return typeof pos === "number" ? `${pos}%` : haState.state;
  }
  return haState.state === "on" ? "On" : haState.state === "off" ? "Off" : haState.state;
}

export function Floorplan2DViewport({ activeFloorId }: ViewportSlotProps) {
  const config = useDashboardStore((s) => s.config);
  const entities = useDashboardStore((s) => s.entities);
  const confirmedEntities = useDashboardStore((s) => s.confirmedEntities);
  const hasEntitySnapshot = useDashboardStore((s) => s.hasEntitySnapshot);
  const locale = useDashboardStore((s) => s.locale);
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const assetUrls = useDashboardStore((s) => s.assetUrls);
  const refreshAssetUrls = useDashboardStore((s) => s.refreshAssetUrls);
  const toggleLight = useDashboardStore((s) => s.toggleLight);
  const toggleSwitch = useDashboardStore((s) => s.toggleSwitch);
  const openEntityControl = useDashboardStore((s) => s.openEntityControl);

  const diagMessages = getDiagnosticsMessages(locale);

  const activeFloor = config?.floors.find((floor) => floor.id === activeFloorId) ?? null;

  const [transform, setTransform] = useState<ViewportTransform>(DEFAULT_VIEWPORT_TRANSFORM);
  const transformRef = useRef<ViewportTransform>(DEFAULT_VIEWPORT_TRANSFORM);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activeFloorV2dRef = useRef<FloorV2dConfig | null>(activeFloor?.v2d ?? null);
  useLayoutEffect(() => {
    activeFloorV2dRef.current = activeFloor?.v2d ?? null;
  }, [activeFloor]);

  const activePointersRef = useRef<Map<number, Point>>(new Map());
  const pointerOriginsRef = useRef<Map<number, Point>>(new Map());
  const gestureStateRef = useRef({
    maxMoveDistance: 0,
    hadMultiTouch: false,
    startedOnInteractive: false,
  });
  const suppressNextClickRef = useRef(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const listenersAttachedRef = useRef(false);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressPointerIdRef = useRef<number | null>(null);
  const assetRetryCountRef = useRef<Map<string, number>>(new Map());

  const handleAssetLoad = useCallback((assetPath: string) => {
    assetRetryCountRef.current.delete(assetPath);
  }, []);

  const handleAssetError = useCallback(
    (assetPath: string) => {
      const attempts = assetRetryCountRef.current.get(assetPath) ?? 0;
      if (attempts >= MAX_ASSET_SIGN_RETRIES) {
        return;
      }
      assetRetryCountRef.current.set(assetPath, attempts + 1);
      void refreshAssetUrls({ force: true }).catch(() => undefined);
    },
    [refreshAssetUrls],
  );

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressPointerIdRef.current = null;
  }, []);

  const updateTransform = useCallback(
    (updater: ViewportTransform | ((prev: ViewportTransform) => ViewportTransform)) => {
      const next = typeof updater === "function" ? updater(transformRef.current) : updater;
      transformRef.current = next;
      setTransform(next);
    },
    [],
  );

  const handleWindowPointerMove = useCallback(
    (event: PointerEvent) => {
      const pointers = activePointersRef.current;
      const prevPoint = pointers.get(event.pointerId);
      if (!prevPoint) {
        return;
      }

      const nextPoint: Point = { x: event.clientX, y: event.clientY };
      const originPoint = pointerOriginsRef.current.get(event.pointerId) ?? prevPoint;
      const moveDistance = distanceBetween(originPoint, nextPoint);
      if (moveDistance > gestureStateRef.current.maxMoveDistance) {
        gestureStateRef.current.maxMoveDistance = moveDistance;
      }
      if (gestureStateRef.current.maxMoveDistance > DRAG_THRESHOLD_PX) {
        suppressNextClickRef.current = true;
        cancelLongPress();
      }

      const floorV2d = activeFloorV2dRef.current;

      if (pointers.size >= 2) {
        cancelLongPress();
        const entries = Array.from(pointers.entries());
        const [firstId, firstPrev] = entries[0];
        const [secondId, secondPrev] = entries[1];

        if ((event.pointerId === firstId || event.pointerId === secondId) && floorV2d) {
          const firstNext = event.pointerId === firstId ? nextPoint : firstPrev;
          const secondNext = event.pointerId === secondId ? nextPoint : secondPrev;
          const prevDistance = distanceBetween(firstPrev, secondPrev);
          const nextDistance = distanceBetween(firstNext, secondNext);
          const prevMidpoint = midpointBetween(firstPrev, secondPrev);
          const nextMidpoint = midpointBetween(firstNext, secondNext);
          const stageRect = readStageRect(stageRef.current, floorV2d);
          updateTransform((prev) =>
            computePinchTransform({
              transform: prev,
              prevDistance,
              nextDistance,
              prevMidpoint,
              nextMidpoint,
              stageRect,
            }),
          );
        }
      } else if (
        pointers.size === 1 &&
        gestureStateRef.current.maxMoveDistance > DRAG_THRESHOLD_PX &&
        transformRef.current.scale > 1 &&
        floorV2d
      ) {
        const deltaX = nextPoint.x - prevPoint.x;
        const deltaY = nextPoint.y - prevPoint.y;
        const stageRect = readStageRect(stageRef.current, floorV2d);
        updateTransform((prev) =>
          computePanTransform({
            transform: prev,
            deltaX,
            deltaY,
            boundsWidth: stageRect.width,
            boundsHeight: stageRect.height,
          }),
        );
      }

      pointers.set(event.pointerId, nextPoint);
    },
    [cancelLongPress, updateTransform],
  );

  const detachWindowListenersRef = useRef<() => void>(() => {});

  const handleWindowPointerEnd = useCallback(
    (event: PointerEvent) => {
      const pointers = activePointersRef.current;
      if (!pointers.has(event.pointerId)) {
        return;
      }

      pointers.delete(event.pointerId);
      pointerOriginsRef.current.delete(event.pointerId);

      if (event.pointerId === longPressPointerIdRef.current || pointers.size === 0) {
        cancelLongPress();
      }

      if (pointers.size === 0) {
        const gesture = gestureStateRef.current;
        const isTap = !gesture.hadMultiTouch && gesture.maxMoveDistance <= DRAG_THRESHOLD_PX;

        if (event.type === "pointercancel") {
          suppressNextClickRef.current = false;
          lastTapRef.current = null;
        } else if (!isTap) {
          suppressNextClickRef.current = true;
          lastTapRef.current = null;
        } else if (
          !gesture.startedOnInteractive &&
          !isInteractiveTarget(event.target)
        ) {
          const now = Date.now();
          const tapPoint: Point = { x: event.clientX, y: event.clientY };
          const prevTap = lastTapRef.current;
          if (
            prevTap &&
            now - prevTap.time <= DOUBLE_TAP_DELAY_MS &&
            distanceBetween(prevTap, tapPoint) <= DOUBLE_TAP_MAX_DRIFT_PX
          ) {
            lastTapRef.current = null;
            updateTransform(DEFAULT_VIEWPORT_TRANSFORM);
          } else {
            lastTapRef.current = { time: now, x: tapPoint.x, y: tapPoint.y };
          }
        } else {
          lastTapRef.current = null;
        }

        detachWindowListenersRef.current();
      }
    },
    [cancelLongPress, updateTransform],
  );

  const detachWindowListeners = useCallback(() => {
    if (!listenersAttachedRef.current) {
      return;
    }
    window.removeEventListener("pointermove", handleWindowPointerMove);
    window.removeEventListener("pointerup", handleWindowPointerEnd);
    window.removeEventListener("pointercancel", handleWindowPointerEnd);
    listenersAttachedRef.current = false;
  }, [handleWindowPointerEnd, handleWindowPointerMove]);

  useLayoutEffect(() => {
    detachWindowListenersRef.current = detachWindowListeners;
  }, [detachWindowListeners]);

  const attachWindowListeners = useCallback(() => {
    if (listenersAttachedRef.current) {
      return;
    }
    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerEnd);
    window.addEventListener("pointercancel", handleWindowPointerEnd);
    listenersAttachedRef.current = true;
  }, [handleWindowPointerEnd, handleWindowPointerMove]);

  const clearPointerState = useCallback(() => {
    cancelLongPress();
    activePointersRef.current.clear();
    pointerOriginsRef.current.clear();
    gestureStateRef.current = {
      maxMoveDistance: 0,
      hadMultiTouch: false,
      startedOnInteractive: false,
    };
    suppressNextClickRef.current = false;
    lastTapRef.current = null;
    detachWindowListeners();
  }, [cancelLongPress, detachWindowListeners]);

  useEffect(() => {
    clearPointerState();
    updateTransform(DEFAULT_VIEWPORT_TRANSFORM);
    return clearPointerState;
  }, [activeFloorId, clearPointerState, updateTransform]);

  const activeFloorKey = activeFloor?.id ?? null;
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) {
      return;
    }
    const handleGestureStart = (event: Event) => {
      event.preventDefault();
    };
    stageEl.addEventListener("gesturestart", handleGestureStart, { passive: false });
    return () => {
      stageEl.removeEventListener("gesturestart", handleGestureStart);
    };
  }, [activeFloorKey]);

  const handleStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }

    const pointers = activePointersRef.current;
    if (pointers.size === 0) {
      suppressNextClickRef.current = false;
      const startedOnInteractive = isInteractiveTarget(event.target);
      gestureStateRef.current = {
        maxMoveDistance: 0,
        hadMultiTouch: false,
        startedOnInteractive,
      };
      if (startedOnInteractive) {
        lastTapRef.current = null;
      }
    }

    const point: Point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, point);
    pointerOriginsRef.current.set(event.pointerId, point);

    if (pointers.size >= 2) {
      gestureStateRef.current.hadMultiTouch = true;
      suppressNextClickRef.current = true;
      cancelLongPress();
    }

    attachWindowListeners();
  };

  const handleStageClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handleStageKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      suppressNextClickRef.current = false;
    }
  };

  const handleStageDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!isInteractiveTarget(event.target)) {
      lastTapRef.current = null;
      updateTransform(DEFAULT_VIEWPORT_TRANSFORM);
    }
  };

  if (!config || !activeFloor) {
    return <div className={styles.emptyState}>Select a floor to view its floorplan.</div>;
  }

  const isDefaultTransform =
    transform.scale === DEFAULT_VIEWPORT_TRANSFORM.scale &&
    transform.x === DEFAULT_VIEWPORT_TRANSFORM.x &&
    transform.y === DEFAULT_VIEWPORT_TRANSFORM.y;

  const handleZoomBy = (delta: number) => {
    lastTapRef.current = null;
    const stageRect = readStageRect(stageRef.current, activeFloor.v2d);
    const center = {
      x: stageRect.left + stageRect.width / 2,
      y: stageRect.top + stageRect.height / 2,
    };
    updateTransform((prev) =>
      zoomAroundFocalPoint({
        transform: prev,
        nextScale: prev.scale + delta,
        prevFocalClient: center,
        nextFocalClient: center,
        stageRect,
      }),
    );
  };

  const handleResetView = () => {
    lastTapRef.current = null;
    updateTransform(DEFAULT_VIEWPORT_TRANSFORM);
  };

  const basePath = activeFloor.v2d.floorPlanImage ?? activeFloor.v2d.baseImage;
  const baseSrc = assetUrls[basePath] ?? basePath;

  const floorEntities = config.entities.filter(
    (entity) => entity.floorId === activeFloor.id && entity.views?.v2d,
  );

  const activeOverlays = (activeFloor.v2d.overlays ?? []).filter(
    (overlay) => entities[overlay.entityId]?.state === "on",
  );

  const handleEntityClick = (entity: EntityBinding, health: EntityHealthStatus) => {
    if (health !== "ok") {
      openEntityControl(entity.entityId);
      return;
    }
    if (entity.kind === "light" && entity.quickControl !== false) {
      void toggleLight(entity.entityId);
      return;
    }
    if (entity.kind === "switch" && entity.quickControl !== false) {
      void toggleSwitch(entity.entityId);
      return;
    }
    openEntityControl(entity.entityId);
  };

  const handleEntityPointerDown = (
    event: ReactPointerEvent<HTMLButtonElement>,
    entity: EntityBinding,
    health: EntityHealthStatus,
  ) => {
    if (entity.kind !== "light" || health !== "ok") {
      return;
    }
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    if (activePointersRef.current.size > 0) {
      cancelLongPress();
      return;
    }
    cancelLongPress();
    const pointerId = event.pointerId;
    longPressPointerIdRef.current = pointerId;
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      longPressPointerIdRef.current = null;
      if (
        activePointersRef.current.size === 1 &&
        activePointersRef.current.has(pointerId) &&
        !gestureStateRef.current.hadMultiTouch &&
        gestureStateRef.current.maxMoveDistance <= DRAG_THRESHOLD_PX
      ) {
        suppressNextClickRef.current = true;
        openEntityControl(entity.entityId);
      }
    }, LONG_PRESS_DELAY_MS);
  };

  const handleEntityContextMenu = (
    event: ReactMouseEvent<HTMLButtonElement>,
    entity: EntityBinding,
    health: EntityHealthStatus,
  ) => {
    if (entity.kind !== "light" || health !== "ok") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    cancelLongPress();
    openEntityControl(entity.entityId);
  };

  const handleEntityKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    entity: EntityBinding,
    health: EntityHealthStatus,
  ) => {
    if (entity.kind !== "light" || health !== "ok") {
      return;
    }
    if (event.key === "ContextMenu" || (event.key === "Enter" && event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      cancelLongPress();
      openEntityControl(entity.entityId);
    }
  };

  return (
    <div className={styles.viewport}>
      <div className={styles.header}>
        <div className={styles.headerInfo}>
          <h2 className={styles.floorHeading}>{activeFloor.name}</h2>
          <span className={styles.floorMeta}>
            2D Floorplan · {activeFloor.v2d.sourceWidth}×{activeFloor.v2d.sourceHeight}
          </span>
        </div>

        <div className={styles.zoomControls} role="group" aria-label="Floorplan zoom controls">
          <button
            type="button"
            className={styles.zoomButton}
            aria-label="Zoom in"
            disabled={transform.scale >= MAX_ZOOM_SCALE}
            onClick={() => handleZoomBy(ZOOM_STEP)}
          >
            <span aria-hidden="true">+</span>
          </button>
          <button
            type="button"
            className={styles.zoomButton}
            aria-label="Zoom out"
            disabled={transform.scale <= MIN_ZOOM_SCALE}
            onClick={() => handleZoomBy(-ZOOM_STEP)}
          >
            <span aria-hidden="true">−</span>
          </button>
          <button
            type="button"
            className={styles.zoomButton}
            aria-label="Reset view"
            disabled={isDefaultTransform}
            onClick={handleResetView}
          >
            <span aria-hidden="true">1:1</span>
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        data-testid="floorplan-stage"
        className={styles.stageFrame}
        style={{ aspectRatio: `${activeFloor.v2d.sourceWidth} / ${activeFloor.v2d.sourceHeight}` }}
        onPointerDown={handleStagePointerDown}
        onClickCapture={handleStageClickCapture}
        onDoubleClick={handleStageDoubleClick}
        onKeyDown={handleStageKeyDown}
      >
        <div
          data-testid="floorplan-transform-layer"
          data-zoom-scale={String(transform.scale)}
          data-pan-x={String(transform.x)}
          data-pan-y={String(transform.y)}
          className={styles.transformLayer}
          style={{
            transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
            transformOrigin: "0 0",
          }}
        >
          <div className={styles.compositeLayer} style={{ isolation: "isolate" }}>
            <img
              key={activeFloor.id}
              src={baseSrc}
              alt={`${activeFloor.name} floorplan`}
              width={activeFloor.v2d.sourceWidth}
              height={activeFloor.v2d.sourceHeight}
              loading="lazy"
              decoding="async"
              draggable={false}
              className={styles.baseImage}
              onLoad={() => handleAssetLoad(basePath)}
              onError={() => handleAssetError(basePath)}
            />

            {activeOverlays.map((overlay) => {
              const placement = computeOverlayPlacement(overlay, activeFloor.v2d);
              const blendMode = resolveOverlayBlendMode(overlay);
              const opacity = computeOverlayOpacity(entities[overlay.entityId]);
              return (
                <img
                  key={`${activeFloor.id}:${overlay.id}`}
                  src={assetUrls[overlay.image] ?? overlay.image}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  data-overlay-entity={overlay.entityId}
                  data-blend-mode={blendMode}
                  className={styles.overlayLayer}
                  style={{
                    ...placement,
                    mixBlendMode: blendMode as CSSProperties["mixBlendMode"],
                    opacity: String(opacity),
                  }}
                  onLoad={() => handleAssetLoad(overlay.image)}
                  onError={() => handleAssetError(overlay.image)}
                />
              );
            })}
          </div>

          <div className={styles.entityLayer}>
            {floorEntities.map((entity) => {
              const v2d = entity.views?.v2d;
              if (!v2d) return null;

              const haState = entities[entity.entityId];
              const health = getEntityHealthStatus(
                entity.entityId,
                confirmedEntities,
                hasEntitySnapshot,
              );
              const isHealthy = health === "ok";
              const isToggleEntity = entity.kind === "light" || entity.kind === "switch";
              const isActive = isHealthy && isEntityActiveState(entity.kind, haState?.state);
              const isPending = Boolean(pendingEntityIds[entity.entityId]);
              const stateLabel = formatPinState(entity, haState);
              const warningBadgeText =
                health === "missing"
                  ? diagMessages.pinWarningMissing
                  : health === "unavailable"
                    ? diagMessages.pinWarningUnavailable
                    : null;
              const warningTitle =
                health === "ok"
                  ? undefined
                  : formatPinWarningBadge(
                      { entityId: entity.entityId, label: entity.label, status: health },
                      locale,
                    );

              return (
                <div
                  key={entity.id}
                  className={styles.pinWrapper}
                  style={{ left: `${v2d.x * 100}%`, top: `${v2d.y * 100}%` }}
                >
                  <button
                    type="button"
                    data-entity-health={health}
                    title={warningTitle}
                    className={`${styles.pinButton} ${isActive ? styles.pinButtonActive : ""} ${
                      !isHealthy ? styles.pinButtonWarning : ""
                    }`}
                    aria-pressed={isHealthy && isToggleEntity ? haState?.state === "on" : undefined}
                    aria-busy={isToggleEntity || isPending ? isPending : undefined}
                    onPointerDown={(event) => handleEntityPointerDown(event, entity, health)}
                    onContextMenu={(event) => handleEntityContextMenu(event, entity, health)}
                    onKeyDown={(event) => handleEntityKeyDown(event, entity, health)}
                    onClick={() => handleEntityClick(entity, health)}
                  >
                    <span
                      aria-hidden="true"
                      className={`${styles.pinDot} ${isActive ? styles.pinDotActive : ""} ${
                        !isHealthy ? styles.pinDotWarning : ""
                      }`}
                    />
                    <span>{entity.label}</span>
                    {warningBadgeText ? (
                      <span
                        className={`${styles.pinWarningBadge} ${
                          health === "missing" ? styles.pinWarningBadgeMissing : ""
                        }`}
                      >
                        {warningBadgeText}
                      </span>
                    ) : (
                      <span className={styles.pinStateTag}>{stateLabel}</span>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
