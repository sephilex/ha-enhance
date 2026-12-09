import type { HaEntityState } from "../contracts";
import type { EntityBinding, EntityKind, QuickTileKind } from "../schema/dashboardConfig";

const CLIMATE_ACTIVE_STATES = new Set([
  "cool",
  "heat",
  "auto",
  "heat_cool",
  "dry",
  "fan_only",
]);

const COVER_ACTIVE_STATES = new Set(["open", "opening"]);

const GENERIC_OCCUPANCY_DEVICE_CLASSES = new Set(["occupancy", "motion", "presence"]);

const KNOWN_DOMAINS = new Set<EntityKind>([
  "light",
  "climate",
  "cover",
  "camera",
  "switch",
  "sensor",
]);

/**
 * Resolve an entity's domain kind from its config binding or Home Assistant entity ID prefix.
 */
export function resolveEntityKind(
  entityId: string,
  binding?: Pick<EntityBinding, "kind">,
): EntityKind {
  if (binding?.kind) {
    return binding.kind;
  }
  const domain = entityId.split(".", 1)[0] as EntityKind | undefined;
  if (domain && KNOWN_DOMAINS.has(domain)) {
    return domain;
  }
  return "sensor";
}

/**
 * Determine whether an entity's current state should render as visually active/engaged.
 */
export function isEntityActiveState(kind: EntityKind, state: string | undefined): boolean {
  if (!state) {
    return false;
  }
  if (kind === "light" || kind === "switch") {
    return state === "on";
  }
  if (kind === "climate") {
    return CLIMATE_ACTIVE_STATES.has(state);
  }
  if (kind === "cover") {
    return COVER_ACTIVE_STATES.has(state);
  }
  return false;
}

/**
 * Determine whether a quick-control tile should render as visually active/engaged.
 * Stateless script and scene tiles never project an active toggle state.
 */
export function isQuickTileActiveState(kind: QuickTileKind, state: string | undefined): boolean {
  if (!state) {
    return false;
  }
  if (kind === "switch" || kind === "input_boolean") {
    return state === "on";
  }
  if (kind === "climate") {
    return CLIMATE_ACTIVE_STATES.has(state);
  }
  if (kind === "cover") {
    return COVER_ACTIVE_STATES.has(state);
  }
  return false;
}

/**
 * Return true only for generic Home Assistant binary_sensor occupancy/motion/presence entities.
 */
export function isGenericOccupancyEntity(
  entityId: string,
  entityState: HaEntityState | undefined,
): boolean {
  if (!entityId.startsWith("binary_sensor.")) {
    return false;
  }
  const deviceClass = entityState?.attributes.device_class;
  if (typeof deviceClass === "string" && deviceClass.length > 0) {
    return GENERIC_OCCUPANCY_DEVICE_CLASSES.has(deviceClass);
  }
  return true;
}

/**
 * Determine whether a generic occupancy/motion/presence binary_sensor currently detects occupancy.
 */
export function isOccupancyActive(entityState: HaEntityState | undefined): boolean {
  return entityState?.state === "on";
}
