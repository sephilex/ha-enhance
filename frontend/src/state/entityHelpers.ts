import type { EntityBinding, EntityKind } from "../schema/dashboardConfig";

const CLIMATE_ACTIVE_STATES = new Set([
  "cool",
  "heat",
  "auto",
  "heat_cool",
  "dry",
  "fan_only",
]);

const COVER_ACTIVE_STATES = new Set(["open", "opening"]);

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
