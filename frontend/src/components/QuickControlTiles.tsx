import { useEffect, useRef, useState } from "react";
import type { HaEntityState } from "../contracts";
import { getEntityHealthStatus } from "../diagnostics/missingEntities";
import { getDiagnosticsMessages } from "../i18n/messages";
import type { QuickTileConfig } from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import { isQuickTileActiveState } from "../state/entityHelpers";
import { resolveActiveFloorState } from "../state/selectors";
import styles from "./SummaryTiles.module.css";

const TRIGGER_FEEDBACK_MS = 1800;

function formatModalTileState(
  tile: QuickTileConfig,
  entity: HaEntityState | undefined,
): string {
  if (!entity || entity.state === "unavailable" || entity.state === "unknown") {
    return "—";
  }
  if (tile.kind === "climate") {
    if (typeof entity.attributes.temperature === "number") {
      return `${entity.attributes.temperature}°C`;
    }
    return entity.state;
  }
  if (tile.kind === "cover") {
    if (typeof entity.attributes.current_position === "number") {
      return `${entity.attributes.current_position}%`;
    }
    return entity.state;
  }
  return entity.state;
}

/**
 * Active-floor quick-control tiles:
 * - switch & input_boolean: optimistic toggle with rollback
 * - script & scene: stateless trigger with transient "Triggered" feedback
 * - climate & cover: modal entry via openEntityControl(entityId)
 */
export function QuickControlTiles() {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const entities = useDashboardStore((s) => s.entities);
  const confirmedEntities = useDashboardStore((s) => s.confirmedEntities);
  const hasEntitySnapshot = useDashboardStore((s) => s.hasEntitySnapshot);
  const locale = useDashboardStore((s) => s.locale);
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const callEntityService = useDashboardStore((s) => s.callEntityService);
  const openEntityControl = useDashboardStore((s) => s.openEntityControl);

  const diagMessages = getDiagnosticsMessages(locale);
  const [triggeredTiles, setTriggeredTiles] = useState<Record<string, boolean>>({});
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const triggerSeqRef = useRef<Map<string, number>>(new Map());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const timers = timersRef.current;
    const seqs = triggerSeqRef.current;
    return () => {
      mountedRef.current = false;
      for (const timerId of timers.values()) {
        clearTimeout(timerId);
      }
      timers.clear();
      seqs.clear();
    };
  }, []);

  const { activeFloor } = resolveActiveFloorState(config, activeFloorId);
  const tiles = activeFloor?.quickTiles ?? [];
  if (!activeFloor || tiles.length === 0) {
    return null;
  }

  const clearTriggeredState = (tileKey: string) => {
    setTriggeredTiles((prev) => {
      if (!prev[tileKey]) {
        return prev;
      }
      const next = { ...prev };
      delete next[tileKey];
      return next;
    });
  };

  const handleTriggerTile = async (
    floorId: string,
    tile: QuickTileConfig & { kind: "script" | "scene" },
  ) => {
    const tileKey = `${floorId}:${tile.id}`;
    const seq = (triggerSeqRef.current.get(tileKey) ?? 0) + 1;
    triggerSeqRef.current.set(tileKey, seq);

    const existingTimer = timersRef.current.get(tileKey);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      timersRef.current.delete(tileKey);
    }
    clearTriggeredState(tileKey);

    const ok = await callEntityService(tile.entityId, {
      domain: tile.kind,
      service: "turn_on",
      target: { entity_id: tile.entityId },
    });

    if (!mountedRef.current || triggerSeqRef.current.get(tileKey) !== seq) {
      return;
    }

    if (!ok) {
      clearTriggeredState(tileKey);
      return;
    }

    setTriggeredTiles((prev) => ({ ...prev, [tileKey]: true }));
    const nextTimer = setTimeout(() => {
      timersRef.current.delete(tileKey);
      if (!mountedRef.current || triggerSeqRef.current.get(tileKey) !== seq) {
        return;
      }
      clearTriggeredState(tileKey);
    }, TRIGGER_FEEDBACK_MS);
    timersRef.current.set(tileKey, nextTimer);
  };

  return (
    <section
      className={styles.section}
      aria-label={`${activeFloor.name} Quick Tiles`}
    >
      <h3 className={styles.sectionHeading}>Quick Tiles</h3>
      <ul className={styles.tileGrid}>
        {tiles.map((tile) => {
          const haState = entities[tile.entityId];
          const health = getEntityHealthStatus(
            tile.entityId,
            confirmedEntities,
            hasEntitySnapshot,
          );
          const isHealthy = health === "ok";
          const isPending = Boolean(pendingEntityIds[tile.entityId]);

          if (tile.kind === "switch" || tile.kind === "input_boolean") {
            const isOn = isHealthy && isQuickTileActiveState(tile.kind, haState?.state);
            const domain = tile.kind;
            return (
              <li key={tile.id}>
                <button
                  type="button"
                  aria-pressed={isHealthy ? isOn : undefined}
                  aria-busy={isPending}
                  disabled={!isHealthy}
                  data-entity-health={health}
                  className={`${styles.tileButton} ${
                    isOn ? styles.tileButtonActive : ""
                  }`}
                  onClick={() =>
                    void callEntityService(tile.entityId, {
                      domain,
                      service: "toggle",
                      target: { entity_id: tile.entityId },
                    })
                  }
                >
                  <span className={styles.tileLabel}>{tile.label}</span>
                  <span className={styles.tileMetaRow}>
                    {!isHealthy ? (
                      <span
                        className={`${styles.healthBadge} ${
                          health === "missing" ? styles.healthBadgeMissing : ""
                        }`}
                      >
                        {health === "missing"
                          ? diagMessages.pinWarningMissing
                          : diagMessages.pinWarningUnavailable}
                      </span>
                    ) : (
                      <span className={styles.tileState}>{isOn ? "On" : "Off"}</span>
                    )}
                  </span>
                </button>
              </li>
            );
          }

          if (tile.kind === "script" || tile.kind === "scene") {
            const tileKey = `${activeFloor.id}:${tile.id}`;
            const isTriggered = Boolean(triggeredTiles[tileKey]);
            const triggerTile = tile as QuickTileConfig & { kind: "script" | "scene" };
            return (
              <li key={tile.id}>
                <button
                  type="button"
                  aria-busy={isPending}
                  disabled={!isHealthy}
                  data-entity-health={health}
                  data-triggered={isTriggered ? "true" : undefined}
                  className={`${styles.tileButton} ${
                    isTriggered ? styles.tileButtonTriggered : ""
                  }`}
                  onClick={() => void handleTriggerTile(activeFloor.id, triggerTile)}
                >
                  <span className={styles.tileLabel}>{tile.label}</span>
                  <span className={styles.tileMetaRow}>
                    {!isHealthy ? (
                      <span
                        className={`${styles.healthBadge} ${
                          health === "missing" ? styles.healthBadgeMissing : ""
                        }`}
                      >
                        {health === "missing"
                          ? diagMessages.pinWarningMissing
                          : diagMessages.pinWarningUnavailable}
                      </span>
                    ) : (
                      <span className={styles.tileState}>
                        {isTriggered
                          ? "Triggered"
                          : tile.kind === "scene"
                            ? "Activate"
                            : "Run"}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          }

          const isActive = isHealthy && isQuickTileActiveState(tile.kind, haState?.state);
          return (
            <li key={tile.id}>
              <button
                type="button"
                aria-label={tile.label}
                data-entity-health={health}
                className={`${styles.tileButton} ${
                  isActive ? styles.tileButtonActive : ""
                }`}
                onClick={() => openEntityControl(tile.entityId)}
              >
                <span className={styles.tileLabel}>{tile.label}</span>
                <span className={styles.tileMetaRow} aria-hidden="true">
                  {!isHealthy ? (
                    <span
                      className={`${styles.healthBadge} ${
                        health === "missing" ? styles.healthBadgeMissing : ""
                      }`}
                    >
                      {health === "missing"
                        ? diagMessages.pinWarningMissing
                        : diagMessages.pinWarningUnavailable}
                    </span>
                  ) : (
                    <span className={styles.tileState}>
                      {formatModalTileState(tile, haState)}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
