import { useDashboardStore } from "../state/DashboardContext";
import styles from "./LightSummaryControls.module.css";

/**
 * Live + optimistic per-floor and whole-home active light counters and strictly scoped batch turn-off actions.
 */
export function LightSummaryControls() {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const entities = useDashboardStore((s) => s.entities);
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const turnOffLights = useDashboardStore((s) => s.turnOffLights);

  if (!config) {
    return null;
  }

  const sortedFloors = [...config.floors].sort((a, b) => a.order - b.order);
  const activeFloor =
    sortedFloors.find((floor) => floor.id === activeFloorId) ?? sortedFloors[0] ?? null;

  const allLights = config.entities.filter((entity) => entity.kind === "light");
  const floorLights = activeFloor
    ? allLights.filter((entity) => entity.floorId === activeFloor.id)
    : [];

  const activeFloorLightIds = floorLights
    .filter((entity) => entities[entity.entityId]?.state === "on")
    .map((entity) => entity.entityId);

  const activeAllLightIds = allLights
    .filter((entity) => entities[entity.entityId]?.state === "on")
    .map((entity) => entity.entityId);

  const isFloorPending = floorLights.some((entity) => Boolean(pendingEntityIds[entity.entityId]));
  const isAllPending = allLights.some((entity) => Boolean(pendingEntityIds[entity.entityId]));

  return (
    <section className={styles.container} aria-label="Lighting summary">
      <div className={styles.countsGrid}>
        <div className={styles.countCard}>
          <span className={styles.countLabel}>
            {activeFloor ? `${activeFloor.name} Lights` : "Floor Lights"}
          </span>
          <span className={styles.countValue}>
            {activeFloorLightIds.length} / {floorLights.length} on
          </span>
        </div>
        <div className={styles.countCard}>
          <span className={styles.countLabel}>All Lights</span>
          <span className={styles.countValue}>
            {activeAllLightIds.length} / {allLights.length} on
          </span>
        </div>
      </div>

      <div className={styles.actionsRow}>
        <button
          type="button"
          className={styles.actionButton}
          disabled={activeFloorLightIds.length === 0}
          aria-busy={isFloorPending}
          onClick={() => void turnOffLights(activeFloorLightIds)}
        >
          Turn Off Floor Lights
        </button>
        <button
          type="button"
          className={styles.actionButton}
          disabled={activeAllLightIds.length === 0}
          aria-busy={isAllPending}
          onClick={() => void turnOffLights(activeAllLightIds)}
        >
          Turn Off All Lights
        </button>
      </div>
    </section>
  );
}
