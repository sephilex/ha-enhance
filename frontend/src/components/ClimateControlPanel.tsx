import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./ClimateCoverPanels.module.css";

const TEMPERATURE_DEBOUNCE_MS = 250;
const CLIMATE_FEATURE_TARGET_TEMPERATURE_RANGE = 2;
const CLIMATE_FEATURE_FAN_MODE = 8;

export interface ClimateControlPanelProps {
  entityId: string;
}

interface DualSetpointDraft {
  low: number;
  high: number;
}

export function ClimateControlPanel({ entityId }: ClimateControlPanelProps) {
  const haState = useDashboardStore((s) => s.entities[entityId]);
  const isPending = useDashboardStore((s) => Boolean(s.pendingEntityIds[entityId]));
  const callEntityService = useDashboardStore((s) => s.callEntityService);

  const singleSliderId = useId();
  const lowSliderId = useId();
  const highSliderId = useId();

  const [draftTemp, setDraftTemp] = useState<number | null>(null);
  const [draftRange, setDraftRange] = useState<DualSetpointDraft | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearDebounceTimer();
    setDraftTemp(null);
    setDraftRange(null);
    return () => {
      clearDebounceTimer();
    };
  }, [entityId, clearDebounceTimer]);

  const attrs = haState?.attributes ?? {};
  const currentTemp = typeof attrs.current_temperature === "number" ? attrs.current_temperature : null;
  const minTemp = typeof attrs.min_temp === "number" ? attrs.min_temp : 16;
  const maxTemp = typeof attrs.max_temp === "number" ? attrs.max_temp : 30;
  const tempStep =
    typeof attrs.target_temp_step === "number" && attrs.target_temp_step > 0
      ? attrs.target_temp_step
      : 1;

  const rawFeatures = attrs.supported_features;
  const hasSupportedFeatures = rawFeatures !== undefined && rawFeatures !== null;
  const parsedFeatures = Number(rawFeatures);
  const supportedFeatures =
    hasSupportedFeatures && Number.isFinite(parsedFeatures) ? parsedFeatures : 0;

  const hasDualSetpointFlag =
    hasSupportedFeatures && (supportedFeatures & CLIMATE_FEATURE_TARGET_TEMPERATURE_RANGE) !== 0;
  let isDualSetpoint = false;
  if (typeof attrs.temperature === "number") {
    isDualSetpoint = false;
  } else if (typeof attrs.target_temp_low === "number" && typeof attrs.target_temp_high === "number") {
    isDualSetpoint = true;
  } else if (hasDualSetpointFlag && haState?.state === "heat_cool") {
    isDualSetpoint = true;
  }

  const confirmedTemp = typeof attrs.temperature === "number" ? attrs.temperature : 22;
  const displayedTemp = draftTemp ?? confirmedTemp;

  const rawLow =
    typeof attrs.target_temp_low === "number"
      ? attrs.target_temp_low
      : Math.max(minTemp, Math.min(maxTemp, 20));
  const rawHigh =
    typeof attrs.target_temp_high === "number"
      ? attrs.target_temp_high
      : Math.max(minTemp, Math.min(maxTemp, 24));
  const confirmedLow = Math.min(rawLow, rawHigh);
  const confirmedHigh = Math.max(rawLow, rawHigh);
  const displayedLow = draftRange?.low ?? confirmedLow;
  const displayedHigh = draftRange?.high ?? confirmedHigh;

  const hvacModes = Array.isArray(attrs.hvac_modes)
    ? attrs.hvac_modes.filter((mode): mode is string => typeof mode === "string" && mode.length > 0)
    : ["off", "cool", "heat", "auto"];

  const fanModes = Array.isArray(attrs.fan_modes)
    ? attrs.fan_modes.filter((mode): mode is string => typeof mode === "string" && mode.length > 0)
    : [];
  const supportsFanMode =
    fanModes.length > 0 &&
    (!hasSupportedFeatures || (supportedFeatures & CLIMATE_FEATURE_FAN_MODE) !== 0);
  const currentFanMode = typeof attrs.fan_mode === "string" ? attrs.fan_mode : null;

  const handleStepTemperature = (delta: number) => {
    clearDebounceTimer();
    setDraftTemp(null);
    const nextTemp = Math.max(minTemp, Math.min(maxTemp, confirmedTemp + delta));
    void callEntityService(entityId, {
      domain: "climate",
      service: "set_temperature",
      serviceData: { temperature: nextTemp },
      target: { entity_id: entityId },
    });
  };

  const handleSingleSliderChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextTemp = Math.max(minTemp, Math.min(maxTemp, Number(event.target.value)));
    setDraftTemp(nextTemp);
    clearDebounceTimer();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      setDraftTemp(null);
      void callEntityService(entityId, {
        domain: "climate",
        service: "set_temperature",
        serviceData: { temperature: nextTemp },
        target: { entity_id: entityId },
      });
    }, TEMPERATURE_DEBOUNCE_MS);
  };

  const scheduleDualTemperatureUpdate = (nextRange: DualSetpointDraft) => {
    setDraftRange(nextRange);
    clearDebounceTimer();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      setDraftRange(null);
      void callEntityService(entityId, {
        domain: "climate",
        service: "set_temperature",
        serviceData: {
          target_temp_low: nextRange.low,
          target_temp_high: nextRange.high,
        },
        target: { entity_id: entityId },
      });
    }, TEMPERATURE_DEBOUNCE_MS);
  };

  const handleLowSliderChange = (event: ChangeEvent<HTMLInputElement>) => {
    const rawValue = Number(event.target.value);
    const clampedLow = Math.max(minTemp, Math.min(displayedHigh, rawValue));
    scheduleDualTemperatureUpdate({
      low: clampedLow,
      high: displayedHigh,
    });
  };

  const handleHighSliderChange = (event: ChangeEvent<HTMLInputElement>) => {
    const rawValue = Number(event.target.value);
    const clampedHigh = Math.min(maxTemp, Math.max(displayedLow, rawValue));
    scheduleDualTemperatureUpdate({
      low: displayedLow,
      high: clampedHigh,
    });
  };

  const handleSelectHvacMode = (mode: string) => {
    clearDebounceTimer();
    setDraftTemp(null);
    setDraftRange(null);
    void callEntityService(entityId, {
      domain: "climate",
      service: "set_hvac_mode",
      serviceData: { hvac_mode: mode },
      target: { entity_id: entityId },
    });
  };

  const handleSelectFanMode = (mode: string) => {
    void callEntityService(entityId, {
      domain: "climate",
      service: "set_fan_mode",
      serviceData: { fan_mode: mode },
      target: { entity_id: entityId },
    });
  };

  return (
    <div className={styles.panel}>
      <div className={styles.statRow}>
        <span className={styles.statLabel}>
          {isDualSetpoint ? "Current / Target Range" : "Current / Target"}
        </span>
        <span className={styles.statValue}>
          {currentTemp !== null ? `${currentTemp}°C` : "—"} /{" "}
          {isDualSetpoint ? `${displayedLow}°C – ${displayedHigh}°C` : `${displayedTemp}°C`}
        </span>
      </div>

      {isDualSetpoint ? (
        <div className={styles.section}>
          <div className={styles.sliderField}>
            <div className={styles.sliderHeader}>
              <label htmlFor={lowSliderId} className={styles.sliderLabel}>
                Low Target Temperature
              </label>
              <span className={styles.sliderValue}>{displayedLow}°C</span>
            </div>
            <input
              id={lowSliderId}
              type="range"
              min={minTemp}
              max={maxTemp}
              step={tempStep}
              value={displayedLow}
              aria-valuetext={`${displayedLow}°C`}
              aria-busy={isPending}
              className={styles.sliderInput}
              onChange={handleLowSliderChange}
            />
          </div>

          <div className={styles.sliderField}>
            <div className={styles.sliderHeader}>
              <label htmlFor={highSliderId} className={styles.sliderLabel}>
                High Target Temperature
              </label>
              <span className={styles.sliderValue}>{displayedHigh}°C</span>
            </div>
            <input
              id={highSliderId}
              type="range"
              min={minTemp}
              max={maxTemp}
              step={tempStep}
              value={displayedHigh}
              aria-valuetext={`${displayedHigh}°C`}
              aria-busy={isPending}
              className={styles.sliderInput}
              onChange={handleHighSliderChange}
            />
          </div>
        </div>
      ) : (
        <div className={styles.section}>
          <div className={styles.controlRow}>
            <button
              type="button"
              className={styles.controlButton}
              aria-busy={isPending}
              onClick={() => handleStepTemperature(-1)}
            >
              Cooler (-1°C)
            </button>
            <button
              type="button"
              className={styles.controlButton}
              aria-busy={isPending}
              onClick={() => handleStepTemperature(1)}
            >
              Warmer (+1°C)
            </button>
          </div>

          <div className={styles.sliderField}>
            <div className={styles.sliderHeader}>
              <label htmlFor={singleSliderId} className={styles.sliderLabel}>
                Target Temperature
              </label>
              <span className={styles.sliderValue}>
                {minTemp}–{maxTemp}°C
              </span>
            </div>
            <input
              id={singleSliderId}
              type="range"
              min={minTemp}
              max={maxTemp}
              step={tempStep}
              value={displayedTemp}
              aria-valuetext={`${displayedTemp}°C`}
              aria-busy={isPending}
              className={styles.sliderInput}
              onChange={handleSingleSliderChange}
            />
          </div>
        </div>
      )}

      <div className={styles.section}>
        <span className={styles.sectionHeading}>HVAC Mode</span>
        <div className={styles.controlRow} role="group" aria-label="HVAC mode">
          {hvacModes.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={haState?.state === mode}
              aria-busy={isPending}
              className={`${styles.controlButton} ${
                haState?.state === mode ? styles.controlButtonActive : ""
              }`}
              onClick={() => handleSelectHvacMode(mode)}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      {supportsFanMode && (
        <div className={styles.section}>
          <span className={styles.sectionHeading}>Fan Mode</span>
          <div className={styles.controlRow} role="group" aria-label="Fan mode">
            {fanModes.map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={currentFanMode === mode}
                aria-busy={isPending}
                className={`${styles.controlButton} ${
                  currentFanMode === mode ? styles.controlButtonActive : ""
                }`}
                onClick={() => handleSelectFanMode(mode)}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
