import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./ClimateCoverPanels.module.css";

const POSITION_DEBOUNCE_MS = 200;
const COVER_FEATURE_SET_POSITION = 4;

export interface CoverControlPanelProps {
  entityId: string;
}

export function CoverControlPanel({ entityId }: CoverControlPanelProps) {
  const haState = useDashboardStore((s) => s.entities[entityId]);
  const isPending = useDashboardStore((s) => Boolean(s.pendingEntityIds[entityId]));
  const callEntityService = useDashboardStore((s) => s.callEntityService);

  const positionSliderId = useId();

  const [draftPosition, setDraftPosition] = useState<number | null>(null);
  const pendingPositionRef = useRef<number | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPositionTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearPositionTimer();
    pendingPositionRef.current = null;
    setDraftPosition(null);
    return () => {
      clearPositionTimer();
      pendingPositionRef.current = null;
    };
  }, [entityId, clearPositionTimer]);

  const attrs = haState?.attributes ?? {};
  const rawFeatures = attrs.supported_features;
  const parsedFeatures = Number(rawFeatures);
  const supportedFeatures =
    rawFeatures !== undefined && rawFeatures !== null && Number.isFinite(parsedFeatures)
      ? parsedFeatures
      : 0;
  const supportsPosition = (supportedFeatures & COVER_FEATURE_SET_POSITION) !== 0;

  const confirmedPosition =
    typeof attrs.current_position === "number"
      ? Math.max(0, Math.min(100, Math.round(attrs.current_position)))
      : null;
  const displayedPosition = draftPosition ?? confirmedPosition;
  const positionText =
    displayedPosition !== null ? `${displayedPosition}%` : haState?.state ?? "unknown";

  const dispatchPosition = (position: number) => {
    clearPositionTimer();
    pendingPositionRef.current = null;
    setDraftPosition(null);
    void callEntityService(entityId, {
      domain: "cover",
      service: "set_cover_position",
      serviceData: { position },
      target: { entity_id: entityId },
    });
  };

  const handlePositionChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextPos = Math.max(0, Math.min(100, Math.round(Number(event.target.value))));
    setDraftPosition(nextPos);
    pendingPositionRef.current = nextPos;
    clearPositionTimer();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      const targetPos = pendingPositionRef.current;
      pendingPositionRef.current = null;
      setDraftPosition(null);
      if (targetPos !== null) {
        void callEntityService(entityId, {
          domain: "cover",
          service: "set_cover_position",
          serviceData: { position: targetPos },
          target: { entity_id: entityId },
        });
      }
    }, POSITION_DEBOUNCE_MS);
  };

  const handlePositionRelease = () => {
    if (pendingPositionRef.current !== null) {
      dispatchPosition(pendingPositionRef.current);
    }
  };

  const handleAction = (service: "open_cover" | "stop_cover" | "close_cover") => {
    clearPositionTimer();
    pendingPositionRef.current = null;
    setDraftPosition(null);
    void callEntityService(entityId, {
      domain: "cover",
      service,
      target: { entity_id: entityId },
    });
  };

  return (
    <div className={styles.panel}>
      <div className={styles.statRow}>
        <span className={styles.statLabel}>Position</span>
        <span className={styles.statValue}>{positionText}</span>
      </div>

      <div className={styles.controlRow}>
        <button
          type="button"
          className={styles.controlButton}
          aria-busy={isPending}
          onClick={() => handleAction("open_cover")}
        >
          Open Blinds
        </button>
        <button
          type="button"
          className={styles.controlButton}
          aria-busy={isPending}
          onClick={() => handleAction("stop_cover")}
        >
          Stop
        </button>
        <button
          type="button"
          className={styles.controlButton}
          aria-busy={isPending}
          onClick={() => handleAction("close_cover")}
        >
          Close Blinds
        </button>
      </div>

      {supportsPosition && (
        <div className={styles.sliderField}>
          <div className={styles.sliderHeader}>
            <label htmlFor={positionSliderId} className={styles.sliderLabel}>
              Position
            </label>
            <span className={styles.sliderValue}>0–100%</span>
          </div>
          <input
            id={positionSliderId}
            type="range"
            min={0}
            max={100}
            step={1}
            value={displayedPosition ?? 0}
            aria-valuetext={`${displayedPosition ?? 0}%`}
            aria-busy={isPending}
            className={styles.sliderInput}
            onChange={handlePositionChange}
            onPointerUp={handlePositionRelease}
          />
        </div>
      )}
    </div>
  );
}
