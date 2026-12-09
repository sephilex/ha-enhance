import type { CallServiceParams, HaEntityState } from "../contracts";

export const DEFAULT_DOMAIN_TIMEOUTS_MS: Record<string, number> = {
  light: 3000,
  switch: 3000,
  input_boolean: 3000,
  climate: 6000,
  cover: 15000,
  default: 5000,
};

const DEFAULT_ON_BRIGHTNESS = 204;

export type OptimisticTimeoutPolicy = Partial<Record<string, number>>;

export interface OptimisticPatch {
  optimisticEntity: HaEntityState;
  expectedState: string | null;
  expectedAttributes: Record<string, unknown>;
}

export interface OptimisticEntry {
  entityId: string;
  token: string;
  domain: string;
  label: string;
  timeoutMs: number;
  optimisticEntity: HaEntityState;
  expectedState: string | null;
  expectedAttributes: Record<string, unknown>;
  previousConfirmedState: string | undefined;
  previousConfirmedUpdatedAt: string | undefined;
  previousConfirmedAttributes?: Record<string, unknown>;
  sawIntermediateMismatch: boolean;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function parseTimestampMs(iso: string | undefined): number | null {
  if (!iso) {
    return null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Resolve confirmation timeout in milliseconds for an entity domain.
 */
export function resolveDomainTimeoutMs(
  domain: string,
  policy?: OptimisticTimeoutPolicy,
): number {
  const domainOverride = policy?.[domain];
  if (isPositiveFinite(domainOverride)) {
    return domainOverride;
  }
  const policyDefault = policy?.default;
  if (isPositiveFinite(policyDefault)) {
    return policyDefault;
  }
  const builtinDomain = DEFAULT_DOMAIN_TIMEOUTS_MS[domain];
  if (isPositiveFinite(builtinDomain)) {
    return builtinDomain;
  }
  return DEFAULT_DOMAIN_TIMEOUTS_MS.default;
}

/**
 * Compute an immediate optimistic state overlay from current effective state and a service call.
 * Returns null for domains/services that do not project a deterministic optimistic state.
 */
export function computeOptimisticPatch(
  currentEffective: HaEntityState | undefined,
  entityId: string,
  params: CallServiceParams,
): OptimisticPatch | null {
  const base: HaEntityState = currentEffective
    ? {
        ...currentEffective,
        attributes: { ...currentEffective.attributes },
      }
    : {
        entity_id: entityId,
        state: "unknown",
        attributes: {},
      };

  const { domain, service, serviceData } = params;

  if (domain === "input_boolean") {
    if (service === "toggle") {
      if (currentEffective?.state !== "on" && currentEffective?.state !== "off") {
        return null;
      }
      const nextState = currentEffective.state === "on" ? "off" : "on";
      return {
        optimisticEntity: {
          ...base,
          state: nextState,
        },
        expectedState: nextState,
        expectedAttributes: {},
      };
    }

    if (service === "turn_on") {
      return {
        optimisticEntity: {
          ...base,
          state: "on",
        },
        expectedState: "on",
        expectedAttributes: {},
      };
    }

    if (service === "turn_off") {
      return {
        optimisticEntity: {
          ...base,
          state: "off",
        },
        expectedState: "off",
        expectedAttributes: {},
      };
    }
  }

  if (domain === "light" || domain === "switch") {
    if (service === "toggle") {
      if (currentEffective?.state !== "on" && currentEffective?.state !== "off") {
        return null;
      }
      const nextState = currentEffective.state === "on" ? "off" : "on";
      const nextAttributes = { ...base.attributes };
      if (domain === "light" && nextState === "on" && nextAttributes.brightness === 0) {
        nextAttributes.brightness = DEFAULT_ON_BRIGHTNESS;
      }
      return {
        optimisticEntity: {
          ...base,
          state: nextState,
          attributes: nextAttributes,
        },
        expectedState: nextState,
        expectedAttributes: {},
      };
    }

    if (service === "turn_on") {
      const nextAttributes = { ...base.attributes };
      const expectedAttributes: Record<string, unknown> = {};
      if (typeof serviceData?.brightness === "number") {
        nextAttributes.brightness = serviceData.brightness;
        expectedAttributes.brightness = serviceData.brightness;
      }
      if (typeof serviceData?.color_temp_kelvin === "number") {
        nextAttributes.color_temp_kelvin = serviceData.color_temp_kelvin;
        expectedAttributes.color_temp_kelvin = serviceData.color_temp_kelvin;
      }
      return {
        optimisticEntity: {
          ...base,
          state: "on",
          attributes: nextAttributes,
        },
        expectedState: "on",
        expectedAttributes,
      };
    }

    if (service === "turn_off") {
      return {
        optimisticEntity: {
          ...base,
          state: "off",
        },
        expectedState: "off",
        expectedAttributes: {},
      };
    }
  }

  if (domain === "cover") {
    if (service === "open_cover") {
      return {
        optimisticEntity: {
          ...base,
          state: "open",
          attributes: {
            ...base.attributes,
            current_position: 100,
          },
        },
        expectedState: "open",
        expectedAttributes: {},
      };
    }

    if (service === "close_cover") {
      return {
        optimisticEntity: {
          ...base,
          state: "closed",
          attributes: {
            ...base.attributes,
            current_position: 0,
          },
        },
        expectedState: "closed",
        expectedAttributes: {},
      };
    }

    if (service === "set_cover_position" && typeof serviceData?.position === "number") {
      const position = Math.max(0, Math.min(100, serviceData.position));
      const nextState = position <= 0 ? "closed" : "open";
      return {
        optimisticEntity: {
          ...base,
          state: nextState,
          attributes: {
            ...base.attributes,
            current_position: position,
          },
        },
        expectedState: nextState,
        expectedAttributes: { current_position: position },
      };
    }

    if (service === "stop_cover") {
      return null;
    }
  }

  if (domain === "climate") {
    if (service === "set_hvac_mode" && typeof serviceData?.hvac_mode === "string") {
      return {
        optimisticEntity: {
          ...base,
          state: serviceData.hvac_mode,
        },
        expectedState: serviceData.hvac_mode,
        expectedAttributes: {},
      };
    }

    if (service === "set_temperature") {
      if (typeof serviceData?.temperature === "number") {
        const targetTemp = serviceData.temperature;
        const projectedState = currentEffective?.state ?? "auto";
        return {
          optimisticEntity: {
            ...base,
            state: projectedState,
            attributes: {
              ...base.attributes,
              temperature: targetTemp,
            },
          },
          expectedState: currentEffective?.state ?? null,
          expectedAttributes: { temperature: targetTemp },
        };
      }

      const hasLow = typeof serviceData?.target_temp_low === "number";
      const hasHigh = typeof serviceData?.target_temp_high === "number";
      if (hasLow || hasHigh) {
        const nextAttributes = { ...base.attributes };
        const expectedAttributes: Record<string, unknown> = {};
        if (hasLow) {
          nextAttributes.target_temp_low = serviceData.target_temp_low;
          expectedAttributes.target_temp_low = serviceData.target_temp_low;
        }
        if (hasHigh) {
          nextAttributes.target_temp_high = serviceData.target_temp_high;
          expectedAttributes.target_temp_high = serviceData.target_temp_high;
        }
        const projectedState = currentEffective?.state ?? "auto";
        return {
          optimisticEntity: {
            ...base,
            state: projectedState,
            attributes: nextAttributes,
          },
          expectedState: currentEffective?.state ?? null,
          expectedAttributes,
        };
      }
    }

    if (service === "set_fan_mode" && typeof serviceData?.fan_mode === "string") {
      const projectedState = currentEffective?.state ?? "auto";
      return {
        optimisticEntity: {
          ...base,
          state: projectedState,
          attributes: {
            ...base.attributes,
            fan_mode: serviceData.fan_mode,
          },
        },
        expectedState: currentEffective?.state ?? null,
        expectedAttributes: { fan_mode: serviceData.fan_mode },
      };
    }
  }

  return null;
}

/**
 * Determine whether an incoming entity snapshot is strictly older than the currently confirmed snapshot.
 */
export function isStaleEntityUpdate(
  incoming: HaEntityState,
  existingConfirmed: HaEntityState | undefined,
): boolean {
  const incomingTs = parseTimestampMs(incoming.last_updated);
  const existingTs = parseTimestampMs(existingConfirmed?.last_updated);
  if (incomingTs === null || existingTs === null) {
    return false;
  }
  return incomingTs < existingTs;
}

function doesAttributeMatch(
  key: string,
  actual: unknown,
  expected: unknown,
  attributes: Record<string, unknown> | undefined,
): boolean {
  if (
    typeof actual !== "number" ||
    typeof expected !== "number" ||
    !Number.isFinite(actual) ||
    !Number.isFinite(expected)
  ) {
    return Object.is(actual, expected);
  }

  switch (key) {
    case "brightness":
      return Math.abs(actual - expected) <= 3;
    case "color_temp_kelvin":
      if (actual > 0 && expected > 0) {
        return Math.abs(1_000_000 / actual - 1_000_000 / expected) <= 1.5;
      }
      return Object.is(actual, expected);
    case "current_position":
      return Math.abs(actual - expected) <= 2;
    case "temperature":
    case "target_temp_low":
    case "target_temp_high": {
      const step =
        typeof attributes?.target_temp_step === "number" && attributes.target_temp_step > 0
          ? attributes.target_temp_step
          : 0.5;
      const tolerance = Math.max(0.25, step / 2);
      return Math.abs(actual - expected) <= tolerance;
    }
    default:
      return Object.is(actual, expected);
  }
}

/**
 * Check whether an entity snapshot matches the expected state and attributes of an optimistic entry.
 */
export function matchesOptimisticExpectation(
  candidate: HaEntityState | undefined,
  expectedState: string | null,
  expectedAttributes: Record<string, unknown>,
): boolean {
  if (!candidate) {
    return false;
  }
  if (expectedState !== null && candidate.state !== expectedState) {
    return false;
  }
  for (const [key, value] of Object.entries(expectedAttributes)) {
    if (!doesAttributeMatch(key, candidate.attributes[key], value, candidate.attributes)) {
      return false;
    }
  }
  return true;
}

/**
 * Determine whether an incoming confirmed entity snapshot reconciles an active optimistic override.
 */
export function doesStateConfirmOverride(
  incoming: HaEntityState,
  entry: OptimisticEntry,
  previousConfirmed: HaEntityState | undefined,
): boolean {
  if (!matchesOptimisticExpectation(incoming, entry.expectedState, entry.expectedAttributes)) {
    return false;
  }

  const baselineAlreadyMatched =
    entry.expectedState !== null &&
    entry.previousConfirmedState === entry.expectedState &&
    Object.entries(entry.expectedAttributes).every(([key, value]) =>
      doesAttributeMatch(
        key,
        entry.previousConfirmedAttributes?.[key],
        value,
        entry.previousConfirmedAttributes,
      ),
    );

  const observedIntermediate =
    entry.sawIntermediateMismatch ||
    (previousConfirmed !== undefined &&
      !matchesOptimisticExpectation(previousConfirmed, entry.expectedState, entry.expectedAttributes));

  if (baselineAlreadyMatched && !observedIntermediate) {
    const incomingTs = parseTimestampMs(incoming.last_updated);
    const baselineTs = parseTimestampMs(entry.previousConfirmedUpdatedAt);
    if (incomingTs !== null && baselineTs !== null && incomingTs <= baselineTs) {
      return false;
    }

    const prevTs = parseTimestampMs(previousConfirmed?.last_updated);
    if (
      incomingTs !== null &&
      prevTs !== null &&
      incomingTs <= prevTs &&
      previousConfirmed?.state === entry.expectedState
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Project confirmed entity states with active optimistic overrides layered on top.
 */
export function projectEntities(
  confirmed: Record<string, HaEntityState>,
  overrides: ReadonlyMap<string, OptimisticEntry>,
): Record<string, HaEntityState> {
  if (overrides.size === 0) {
    return confirmed;
  }
  const projected: Record<string, HaEntityState> = { ...confirmed };
  for (const [entityId, entry] of overrides.entries()) {
    projected[entityId] = entry.optimisticEntity;
  }
  return projected;
}
