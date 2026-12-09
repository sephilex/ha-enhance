import type { HaEntityState } from "../contracts";
import {
  DEFAULT_LOCALE,
  formatMissingEntityMessage,
  formatUnavailableEntityMessage,
  type Locale,
} from "../i18n/messages";
import type { DashboardConfig } from "../schema/dashboardConfig";

export type EntityHealthStatus = "ok" | "missing" | "unavailable";

export type MissingEntitySource = "entity" | "summaryWidget";

export interface MissingEntityDiagnostic {
  entityId: string;
  label: string;
  floorId?: string;
  status: Exclude<EntityHealthStatus, "ok">;
  source: MissingEntitySource;
  message: string;
}

/**
 * Compute whether a single configured entity is healthy, missing from HA, or unavailable.
 * Always reports "ok" before the initial HA state snapshot arrives to prevent startup flicker.
 */
export function getEntityHealthStatus(
  entityId: string,
  confirmedEntities: Record<string, HaEntityState>,
  hasEntitySnapshot: boolean,
): EntityHealthStatus {
  if (!hasEntitySnapshot) {
    return "ok";
  }

  if (
    !Object.prototype.hasOwnProperty.call(confirmedEntities, entityId) ||
    confirmedEntities[entityId] === undefined
  ) {
    return "missing";
  }

  if (confirmedEntities[entityId]?.state === "unavailable") {
    return "unavailable";
  }

  return "ok";
}

function buildDiagnostic(
  params: {
    entityId: string;
    label: string;
    floorId?: string;
    status: Exclude<EntityHealthStatus, "ok">;
    source: MissingEntitySource;
  },
  locale: Locale,
): MissingEntityDiagnostic {
  const message =
    params.status === "missing"
      ? formatMissingEntityMessage({ entityId: params.entityId, label: params.label }, locale)
      : formatUnavailableEntityMessage(
          { entityId: params.entityId, label: params.label },
          locale,
        );

  return {
    entityId: params.entityId,
    label: params.label,
    ...(params.floorId !== undefined ? { floorId: params.floorId } : {}),
    status: params.status,
    source: params.source,
    message,
  };
}

/**
 * Inspect configured floorplan entities and summary widgets against confirmed Home Assistant states.
 */
export function detectMissingEntities(
  config: DashboardConfig | null,
  confirmedEntities: Record<string, HaEntityState>,
  hasEntitySnapshot: boolean,
  locale: Locale = DEFAULT_LOCALE,
): MissingEntityDiagnostic[] {
  if (!config || !hasEntitySnapshot) {
    return [];
  }

  const diagnostics: MissingEntityDiagnostic[] = [];
  const coveredEntityIds = new Set<string>();

  for (const entity of config.entities) {
    coveredEntityIds.add(entity.entityId);
    const status = getEntityHealthStatus(entity.entityId, confirmedEntities, hasEntitySnapshot);
    if (status !== "ok") {
      diagnostics.push(
        buildDiagnostic(
          {
            entityId: entity.entityId,
            label: entity.label,
            floorId: entity.floorId,
            status,
            source: "entity",
          },
          locale,
        ),
      );
    }
  }

  for (const widget of config.summaryWidgets ?? []) {
    if (coveredEntityIds.has(widget.entityId)) {
      continue;
    }
    coveredEntityIds.add(widget.entityId);
    const status = getEntityHealthStatus(widget.entityId, confirmedEntities, hasEntitySnapshot);
    if (status !== "ok") {
      diagnostics.push(
        buildDiagnostic(
          {
            entityId: widget.entityId,
            label: widget.label,
            floorId: widget.floorId,
            status,
            source: "summaryWidget",
          },
          locale,
        ),
      );
    }
  }

  return diagnostics;
}
