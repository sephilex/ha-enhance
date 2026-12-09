import type { CSSProperties } from "react";
import type { HaEntityState, ViewportSlotProps } from "../contracts";
import type { EntityBinding } from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import { isEntityActiveState } from "../state/entityHelpers";
import {
  computeOverlayOpacity,
  computeOverlayPlacement,
  resolveOverlayBlendMode,
} from "./floorplanOverlayGeometry";
import styles from "./Floorplan2DViewport.module.css";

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
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const assetUrls = useDashboardStore((s) => s.assetUrls);
  const toggleLight = useDashboardStore((s) => s.toggleLight);
  const toggleSwitch = useDashboardStore((s) => s.toggleSwitch);
  const openEntityControl = useDashboardStore((s) => s.openEntityControl);

  const activeFloor = config?.floors.find((floor) => floor.id === activeFloorId) ?? null;

  if (!config || !activeFloor) {
    return <div className={styles.emptyState}>Select a floor to view its floorplan.</div>;
  }

  const basePath = activeFloor.v2d.floorPlanImage ?? activeFloor.v2d.baseImage;
  const baseSrc = assetUrls[basePath] ?? basePath;

  const floorEntities = config.entities.filter(
    (entity) => entity.floorId === activeFloor.id && entity.views?.v2d,
  );

  const activeOverlays = (activeFloor.v2d.overlays ?? []).filter(
    (overlay) => entities[overlay.entityId]?.state === "on",
  );

  const handleEntityClick = (entity: EntityBinding) => {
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

  return (
    <div className={styles.viewport}>
      <div className={styles.header}>
        <h2 className={styles.floorHeading}>{activeFloor.name}</h2>
        <span className={styles.floorMeta}>
          2D Floorplan · {activeFloor.v2d.sourceWidth}×{activeFloor.v2d.sourceHeight}
        </span>
      </div>

      <div
        data-testid="floorplan-stage"
        className={styles.stageFrame}
        style={{ aspectRatio: `${activeFloor.v2d.sourceWidth} / ${activeFloor.v2d.sourceHeight}` }}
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
              />
            );
          })}
        </div>

        <div className={styles.entityLayer}>
          {floorEntities.map((entity) => {
            const v2d = entity.views?.v2d;
            if (!v2d) return null;

            const haState = entities[entity.entityId];
            const isToggleEntity = entity.kind === "light" || entity.kind === "switch";
            const isActive = isEntityActiveState(entity.kind, haState?.state);
            const isPending = Boolean(pendingEntityIds[entity.entityId]);
            const stateLabel = formatPinState(entity, haState);

            return (
              <div
                key={entity.id}
                className={styles.pinWrapper}
                style={{ left: `${v2d.x * 100}%`, top: `${v2d.y * 100}%` }}
              >
                <button
                  type="button"
                  className={`${styles.pinButton} ${isActive ? styles.pinButtonActive : ""}`}
                  aria-pressed={isToggleEntity ? haState?.state === "on" : undefined}
                  aria-busy={isToggleEntity || isPending ? isPending : undefined}
                  onClick={() => handleEntityClick(entity)}
                >
                  <span
                    aria-hidden="true"
                    className={`${styles.pinDot} ${isActive ? styles.pinDotActive : ""}`}
                  />
                  <span>{entity.label}</span>
                  <span className={styles.pinStateTag}>{stateLabel}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
