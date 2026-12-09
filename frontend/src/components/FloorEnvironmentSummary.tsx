import type { HaEntityState } from "../contracts";
import type { FloorEnvironment } from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import { isGenericOccupancyEntity, isOccupancyActive } from "../state/entityHelpers";
import { resolveActiveFloorState } from "../state/selectors";
import styles from "./SummaryTiles.module.css";

/**
 * Determine whether a floor environment block has at least one configured metric
 * or generic binary_sensor occupancy/motion/presence badge to display.
 */
export function hasVisibleFloorEnvironment(
  env: FloorEnvironment | undefined,
  entities: Record<string, HaEntityState>,
): boolean {
  if (!env) {
    return false;
  }
  const hasMetric = Boolean(
    env.temperatureEntityId ||
      env.humidityEntityId ||
      env.weatherEntityId ||
      env.powerEntityId ||
      env.energyEntityId,
  );
  if (hasMetric) {
    return true;
  }
  return (env.occupancyEntityIds ?? []).some((entityId) =>
    isGenericOccupancyEntity(entityId, entities[entityId]),
  );
}

const WEATHER_CONDITION_LABELS: Record<string, string> = {
  "clear-night": "Clear Night",
  cloudy: "Cloudy",
  exceptional: "Exceptional",
  fog: "Fog",
  hail: "Hail",
  lightning: "Lightning",
  "lightning-rainy": "Thunderstorm",
  partlycloudy: "Partly Cloudy",
  pouring: "Pouring",
  rainy: "Rainy",
  snowy: "Snowy",
  "snowy-rainy": "Sleet",
  sunny: "Sunny",
  windy: "Windy",
  "windy-variant": "Windy",
};

function isUsableState(entity: HaEntityState | undefined): entity is HaEntityState {
  return (
    entity !== undefined &&
    entity.state !== "unavailable" &&
    entity.state !== "unknown"
  );
}

function formatNumericSensor(
  entity: HaEntityState | undefined,
  defaultUnit: string,
  spaceBeforeUnit: boolean,
): string {
  if (!isUsableState(entity)) {
    return "—";
  }
  const unit =
    typeof entity.attributes.unit_of_measurement === "string" &&
    entity.attributes.unit_of_measurement.length > 0
      ? entity.attributes.unit_of_measurement
      : defaultUnit;
  if (!unit) {
    return entity.state;
  }
  return spaceBeforeUnit ? `${entity.state} ${unit}` : `${entity.state}${unit}`;
}

function formatWeatherCondition(state: string): string {
  const mapped = WEATHER_CONDITION_LABELS[state];
  if (mapped) {
    return mapped;
  }
  return state
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatOccupancyName(entityId: string, entity: HaEntityState | undefined): string {
  const friendlyName = entity?.attributes.friendly_name;
  if (typeof friendlyName === "string" && friendlyName.trim().length > 0) {
    return friendlyName.trim();
  }
  const rawObjectId = entityId.split(".").slice(1).join(".");
  return rawObjectId
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Per-floor live environmental summary: temperature, humidity, current weather,
 * power/energy sensors, and generic binary_sensor occupancy/motion/presence badges.
 */
export function FloorEnvironmentSummary() {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const entities = useDashboardStore((s) => s.entities);

  const { activeFloor } = resolveActiveFloorState(config, activeFloorId);
  const env = activeFloor?.environment;
  if (!activeFloor || !env || !hasVisibleFloorEnvironment(env, entities)) {
    return null;
  }

  const hasScalarMetric = Boolean(
    env.temperatureEntityId ||
      env.humidityEntityId ||
      env.weatherEntityId ||
      env.powerEntityId ||
      env.energyEntityId,
  );

  const tempEntity = env.temperatureEntityId ? entities[env.temperatureEntityId] : undefined;
  const humidityEntity = env.humidityEntityId ? entities[env.humidityEntityId] : undefined;
  const weatherEntity = env.weatherEntityId ? entities[env.weatherEntityId] : undefined;
  const powerEntity = env.powerEntityId ? entities[env.powerEntityId] : undefined;
  const energyEntity = env.energyEntityId ? entities[env.energyEntityId] : undefined;

  const occupancySensors = (env.occupancyEntityIds ?? []).filter((entityId) =>
    isGenericOccupancyEntity(entityId, entities[entityId]),
  );

  const weatherUsable = isUsableState(weatherEntity);
  const weatherTemp =
    weatherUsable && typeof weatherEntity.attributes.temperature === "number"
      ? `${weatherEntity.attributes.temperature}${
          typeof weatherEntity.attributes.temperature_unit === "string"
            ? weatherEntity.attributes.temperature_unit
            : "°C"
        }`
      : null;

  return (
    <section
      className={styles.section}
      aria-label={`${activeFloor.name} Environment`}
    >
      <h3 className={styles.sectionHeading}>{activeFloor.name} Environment</h3>
      {hasScalarMetric && (
        <dl className={styles.metricsGrid}>
          {env.temperatureEntityId && (
            <div className={styles.metricCard}>
              <dt className={styles.metricLabel}>Temperature</dt>
              <dd className={styles.metricValue}>
                {formatNumericSensor(tempEntity, "°C", false)}
              </dd>
            </div>
          )}
          {env.humidityEntityId && (
            <div className={styles.metricCard}>
              <dt className={styles.metricLabel}>Humidity</dt>
              <dd className={styles.metricValue}>
                {formatNumericSensor(humidityEntity, "%", false)}
              </dd>
            </div>
          )}
          {env.powerEntityId && (
            <div className={styles.metricCard}>
              <dt className={styles.metricLabel}>Power</dt>
              <dd className={styles.metricValue}>
                {formatNumericSensor(powerEntity, "W", true)}
              </dd>
            </div>
          )}
          {env.energyEntityId && (
            <div className={styles.metricCard}>
              <dt className={styles.metricLabel}>Energy</dt>
              <dd className={styles.metricValue}>
                {formatNumericSensor(energyEntity, "kWh", true)}
              </dd>
            </div>
          )}
          {env.weatherEntityId && (
            <div className={`${styles.metricCard} ${styles.metricCardWide}`}>
              <dt className={styles.metricLabel}>Weather</dt>
              <dd className={`${styles.metricValue} ${styles.weatherRow}`}>
                <span>{weatherUsable ? formatWeatherCondition(weatherEntity.state) : "—"}</span>
                {weatherTemp && <span className={styles.weatherTemp}>{weatherTemp}</span>}
              </dd>
            </div>
          )}
        </dl>
      )}

      {occupancySensors.length > 0 && (
        <ul className={styles.occupancyList} aria-label="Floor Occupancy">
          {occupancySensors.map((entityId) => {
            const sensorState = entities[entityId];
            const usable = isUsableState(sensorState);
            const occupied = usable && isOccupancyActive(sensorState);
            const statusText = !usable ? "—" : occupied ? "Occupied" : "Clear";

            return (
              <li
                key={entityId}
                className={`${styles.occupancyBadge} ${
                  occupied ? styles.occupancyBadgeActive : ""
                }`}
                data-occupied={occupied ? "true" : "false"}
                data-occupancy-state={usable ? (occupied ? "occupied" : "clear") : "unavailable"}
              >
                <span
                  aria-hidden="true"
                  className={`${styles.occupancyDot} ${
                    occupied ? styles.occupancyDotActive : ""
                  }`}
                />
                <span>{formatOccupancyName(entityId, sensorState)}</span>
                <span className={styles.occupancyStatus}>{statusText}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
