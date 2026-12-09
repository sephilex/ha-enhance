import type { CSSProperties } from "react";
import type { HaEntityState, ViewportSlotProps } from "../contracts";
import type { EntityBinding, FloorOverlay } from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import { isEntityActiveState } from "../state/entityHelpers";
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

function getOverlayStyle(overlay: FloorOverlay): CSSProperties {
  return {
    left: `${(overlay.cropX / overlay.sourceWidth) * 100}%`,
    top: `${(overlay.cropY / overlay.sourceHeight) * 100}%`,
    width: `${(overlay.width / overlay.sourceWidth) * 100}%`,
    height: `${(overlay.height / overlay.sourceHeight) * 100}%`,
    mixBlendMode: (overlay.blendMode as CSSProperties["mixBlendMode"]) ?? "screen",
  };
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

  const baseSrc =
    assetUrls[activeFloor.v2d.floorPlanImage ?? activeFloor.v2d.baseImage] ??
    activeFloor.v2d.baseImage;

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
        className={styles.stageFrame}
        style={{ aspectRatio: `${activeFloor.v2d.sourceWidth} / ${activeFloor.v2d.sourceHeight}` }}
      >
        <img
          src={baseSrc}
          alt={`${activeFloor.name} floorplan`}
          width={activeFloor.v2d.sourceWidth}
          height={activeFloor.v2d.sourceHeight}
          className={styles.baseImage}
        />

        {activeOverlays.map((overlay) => (
          <img
            key={overlay.id}
            src={assetUrls[overlay.image] ?? overlay.image}
            alt=""
            aria-hidden="true"
            data-overlay-entity={overlay.entityId}
            className={styles.overlayLayer}
            style={getOverlayStyle(overlay)}
          />
        ))}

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
