import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./LightControlPanel.module.css";

const SLIDER_THROTTLE_MS = 120;

export interface LightControlPanelProps {
  entityId: string;
}

interface LightCapabilities {
  supportsBrightness: boolean;
  supportsColorTemp: boolean;
}

function detectLightCapabilities(attributes: Record<string, unknown> | undefined): LightCapabilities {
  const rawModes = attributes?.supported_color_modes;
  if (Array.isArray(rawModes)) {
    const modes = rawModes.filter((mode): mode is string => typeof mode === "string");
    return {
      supportsBrightness: modes.some((mode) => mode !== "onoff" && mode !== "unknown"),
      supportsColorTemp: modes.includes("color_temp"),
    };
  }

  return {
    supportsBrightness: typeof attributes?.brightness === "number",
    supportsColorTemp:
      typeof attributes?.color_temp_kelvin === "number" ||
      typeof attributes?.min_color_temp_kelvin === "number" ||
      typeof attributes?.max_color_temp_kelvin === "number",
  };
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function useThrottledSlider(params: {
  entityId: string;
  confirmedValue: number;
  isPending: boolean;
  onCommit: (value: number) => void;
}) {
  const { entityId, confirmedValue, isPending, onCommit } = params;
  const [draft, setDraft] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const isDraggingRef = useRef(false);
  const lastDispatchMsRef = useRef(-Infinity);
  const trailingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTrailingValueRef = useRef<number | null>(null);
  const prevIsPendingRef = useRef(isPending);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  const clearTrailingTimer = useCallback(() => {
    if (trailingTimerRef.current !== null) {
      clearTimeout(trailingTimerRef.current);
      trailingTimerRef.current = null;
    }
  }, []);

  const reset = useCallback(() => {
    clearTrailingTimer();
    pendingTrailingValueRef.current = null;
    lastDispatchMsRef.current = -Infinity;
    isDraggingRef.current = false;
    setIsDragging(false);
    setDraft(null);
  }, [clearTrailingTimer]);

  useEffect(() => {
    reset();
    return clearTrailingTimer;
  }, [entityId, reset, clearTrailingTimer]);

  const flushEnd = useCallback(() => {
    if (!isDraggingRef.current && pendingTrailingValueRef.current === null) {
      return;
    }
    isDraggingRef.current = false;
    setIsDragging(false);

    if (pendingTrailingValueRef.current !== null) {
      const queued = pendingTrailingValueRef.current;
      pendingTrailingValueRef.current = null;
      clearTrailingTimer();
      lastDispatchMsRef.current = Date.now();
      onCommitRef.current(queued);
    }
  }, [clearTrailingTimer]);

  useEffect(() => {
    if (!isDragging) {
      return;
    }
    const handleWindowEnd = () => {
      flushEnd();
    };
    window.addEventListener("pointerup", handleWindowEnd);
    window.addEventListener("pointercancel", handleWindowEnd);
    return () => {
      window.removeEventListener("pointerup", handleWindowEnd);
      window.removeEventListener("pointercancel", handleWindowEnd);
    };
  }, [isDragging, flushEnd]);

  useEffect(() => {
    const wasPending = prevIsPendingRef.current;
    prevIsPendingRef.current = isPending;

    if (isDragging) {
      return;
    }
    if (wasPending && !isPending) {
      pendingTrailingValueRef.current = null;
      clearTrailingTimer();
      setDraft(null);
      return;
    }
    if (pendingTrailingValueRef.current === null) {
      setDraft(null);
    }
  }, [isDragging, confirmedValue, isPending, clearTrailingTimer]);

  const handlePointerDown = useCallback(() => {
    isDraggingRef.current = true;
    setIsDragging(true);
  }, []);

  const handleChange = useCallback(
    (nextValue: number) => {
      setDraft(nextValue);
      const now = Date.now();
      const elapsed = now - lastDispatchMsRef.current;

      if (elapsed >= SLIDER_THROTTLE_MS) {
        clearTrailingTimer();
        pendingTrailingValueRef.current = null;
        lastDispatchMsRef.current = now;
        onCommitRef.current(nextValue);
        return;
      }

      pendingTrailingValueRef.current = nextValue;
      if (trailingTimerRef.current === null) {
        const remaining = Math.max(1, SLIDER_THROTTLE_MS - elapsed);
        trailingTimerRef.current = setTimeout(() => {
          trailingTimerRef.current = null;
          const queued = pendingTrailingValueRef.current;
          pendingTrailingValueRef.current = null;
          if (queued !== null) {
            lastDispatchMsRef.current = Date.now();
            onCommitRef.current(queued);
          }
        }, remaining);
      }
    },
    [clearTrailingTimer],
  );

  return {
    value: draft ?? confirmedValue,
    handlePointerDown,
    handlePointerEnd: flushEnd,
    handleChange,
    cancelPending: reset,
  };
}

/**
 * Capability-adaptive light control panel with throttled brightness/CCT sliders and optimistic rollback sync.
 */
export function LightControlPanel({ entityId }: LightControlPanelProps) {
  const brightnessId = useId();
  const colorTempId = useId();

  const haState = useDashboardStore((s) => s.entities[entityId]);
  const isPending = useDashboardStore((s) => Boolean(s.pendingEntityIds[entityId]));
  const toggleLight = useDashboardStore((s) => s.toggleLight);
  const callEntityService = useDashboardStore((s) => s.callEntityService);

  const attrs = haState?.attributes;
  const isOn = haState?.state === "on";
  const { supportsBrightness, supportsColorTemp } = detectLightCapabilities(attrs);

  const confirmedBrightness =
    typeof attrs?.brightness === "number" && Number.isFinite(attrs.brightness) && attrs.brightness > 0
      ? clampInt(attrs.brightness, 1, 255)
      : isOn
        ? 255
        : 1;

  const minKelvin =
    typeof attrs?.min_color_temp_kelvin === "number" && Number.isFinite(attrs.min_color_temp_kelvin)
      ? Math.round(attrs.min_color_temp_kelvin)
      : 2000;
  const maxKelvin = Math.max(
    minKelvin,
    typeof attrs?.max_color_temp_kelvin === "number" && Number.isFinite(attrs.max_color_temp_kelvin)
      ? Math.round(attrs.max_color_temp_kelvin)
      : 6500,
  );
  const confirmedKelvin = clampInt(
    typeof attrs?.color_temp_kelvin === "number" && Number.isFinite(attrs.color_temp_kelvin)
      ? attrs.color_temp_kelvin
      : 3000,
    minKelvin,
    maxKelvin,
  );

  const brightnessSlider = useThrottledSlider({
    entityId,
    confirmedValue: confirmedBrightness,
    isPending,
    onCommit: (nextBrightness) => {
      const clamped = clampInt(nextBrightness, 1, 255);
      void callEntityService(entityId, {
        domain: "light",
        service: "turn_on",
        serviceData: { brightness: clamped },
        target: { entity_id: entityId },
      });
    },
  });

  const colorTempSlider = useThrottledSlider({
    entityId,
    confirmedValue: confirmedKelvin,
    isPending,
    onCommit: (nextKelvin) => {
      const clamped = clampInt(nextKelvin, minKelvin, maxKelvin);
      void callEntityService(entityId, {
        domain: "light",
        service: "turn_on",
        serviceData: { color_temp_kelvin: clamped },
        target: { entity_id: entityId },
      });
    },
  });

  const handleTogglePower = () => {
    brightnessSlider.cancelPending();
    colorTempSlider.cancelPending();
    void toggleLight(entityId);
  };

  return (
    <div className={styles.panel}>
      <div className={styles.statRow}>
        <span className={styles.statLabel}>State</span>
        <span className={styles.statValue}>{haState?.state ?? "unknown"}</span>
      </div>

      {supportsBrightness && (
        <div className={styles.sliderGroup}>
          <div className={styles.sliderHeader}>
            <label htmlFor={brightnessId} className={styles.sliderLabel}>
              Brightness
            </label>
            <span className={styles.sliderValue}>{brightnessSlider.value} / 255</span>
          </div>
          <input
            id={brightnessId}
            type="range"
            min={1}
            max={255}
            step={1}
            value={brightnessSlider.value}
            className={styles.sliderInput}
            onPointerDown={brightnessSlider.handlePointerDown}
            onPointerUp={brightnessSlider.handlePointerEnd}
            onPointerCancel={brightnessSlider.handlePointerEnd}
            onChange={(event) =>
              brightnessSlider.handleChange(clampInt(Number(event.target.value), 1, 255))
            }
          />
          <div className={styles.sliderBounds} aria-hidden="true">
            <span>1</span>
            <span>255</span>
          </div>
        </div>
      )}

      {supportsColorTemp && (
        <div className={styles.sliderGroup}>
          <div className={styles.sliderHeader}>
            <label htmlFor={colorTempId} className={styles.sliderLabel}>
              Color Temperature
            </label>
            <span className={styles.sliderValue}>{colorTempSlider.value}K</span>
          </div>
          <input
            id={colorTempId}
            type="range"
            min={minKelvin}
            max={maxKelvin}
            step={50}
            value={colorTempSlider.value}
            className={styles.sliderInput}
            onPointerDown={colorTempSlider.handlePointerDown}
            onPointerUp={colorTempSlider.handlePointerEnd}
            onPointerCancel={colorTempSlider.handlePointerEnd}
            onChange={(event) =>
              colorTempSlider.handleChange(
                clampInt(Number(event.target.value), minKelvin, maxKelvin),
              )
            }
          />
          <div className={styles.sliderBounds} aria-hidden="true">
            <span>{minKelvin}K</span>
            <span>{maxKelvin}K</span>
          </div>
        </div>
      )}

      <div className={styles.controlRow}>
        <button
          type="button"
          aria-pressed={isOn}
          aria-busy={isPending}
          className={`${styles.controlButton} ${isOn ? styles.controlButtonActive : ""}`}
          onClick={handleTogglePower}
        >
          {isOn ? "Turn Off" : "Turn On"}
        </button>
      </div>
    </div>
  );
}
