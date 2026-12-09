import type { z } from "zod";
import {
  DEFAULT_LOCALE,
  formatConfigIssueMessage,
  formatUnsupportedSchemaVersion,
  type DiagnosticsConfigIssueCode,
  type Locale,
} from "../i18n/messages";
import {
  DashboardConfigSchema,
  DashboardMetadataSchema,
  EntityBindingSchema,
  FloorEnvironmentSchema,
  FloorOverlaySchema,
  FloorSchema,
  QuickTileSchema,
  SummaryWidgetSchema,
  type DashboardConfig,
  type DashboardMetadata,
  type EntityBinding,
  type FloorConfig,
  type FloorOverlay,
  type QuickTileConfig,
  type SummaryWidget,
} from "./dashboardConfig";

export const SUPPORTED_SCHEMA_VERSION = 1 as const;

export type ConfigDiagnosticCode = DiagnosticsConfigIssueCode;

export interface ConfigDiagnosticIssue {
  code: ConfigDiagnosticCode;
  path: string;
  message: string;
  severity: "warning" | "error";
}

export interface SchemaVersionWarning {
  found: unknown;
  expected: typeof SUPPORTED_SCHEMA_VERSION;
  message: string;
}

export interface TolerantConfigResult {
  config: DashboardConfig | null;
  issues: ConfigDiagnosticIssue[];
  schemaVersionWarning: SchemaVersionWarning | null;
}

const KNOWN_TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "dashboard",
  "floors",
  "entities",
  "summaryWidgets",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function summarizeZodError(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) {
    return "validation failed";
  }
  const pathStr = first.path.length > 0 ? `${first.path.join(".")}: ` : "";
  return `${pathStr}${first.message}`;
}

function readOptionalString(obj: unknown, key: string): string | undefined {
  if (!isPlainObject(obj)) {
    return undefined;
  }
  const value = obj[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function sanitizeMetadata(
  rawDashboard: unknown,
  locale: Locale,
  issues: ConfigDiagnosticIssue[],
): DashboardMetadata {
  const parsed = DashboardMetadataSchema.safeParse(rawDashboard);
  if (parsed.success && parsed.data.title.trim().length > 0) {
    return parsed.data;
  }

  const rawTitle = isPlainObject(rawDashboard) ? rawDashboard.title : undefined;
  const fallbackTitle =
    typeof rawTitle === "string" && rawTitle.trim().length > 0
      ? rawTitle.trim()
      : "HA Enhance";

  const detail = parsed.success
    ? "title must not be blank"
    : summarizeZodError(parsed.error);

  issues.push({
    code: "invalid_dashboard_metadata",
    path: "dashboard",
    message: formatConfigIssueMessage(
      { code: "invalid_dashboard_metadata", detail },
      locale,
    ),
    severity: "warning",
  });

  return { title: fallbackTitle };
}

interface ParsedFloorEntry {
  floor: FloorConfig;
  sourceIndex: number;
  overlaySourceIndices: number[];
}

function deduplicateQuickTiles(
  quickTiles: QuickTileConfig[],
  floorIndex: number,
  floorId: string,
  sourceIndices: number[],
  locale: Locale,
  issues: ConfigDiagnosticIssue[],
): QuickTileConfig[] {
  const seenIds = new Set<string>();
  const unique: QuickTileConfig[] = [];
  for (let i = 0; i < quickTiles.length; i += 1) {
    const tile = quickTiles[i];
    const origIdx = sourceIndices[i] ?? i;
    if (seenIds.has(tile.id)) {
      issues.push({
        code: "duplicate_quick_tile_id",
        path: `floors[${floorIndex}].quickTiles[${origIdx}].id`,
        message: formatConfigIssueMessage(
          {
            code: "duplicate_quick_tile_id",
            id: tile.id,
            floorId,
          },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }
    seenIds.add(tile.id);
    unique.push(tile);
  }
  return unique;
}

function parseFloorsSection(
  rawFloors: unknown,
  locale: Locale,
  issues: ConfigDiagnosticIssue[],
): ParsedFloorEntry[] {
  if (!Array.isArray(rawFloors) || rawFloors.length === 0) {
    issues.push({
      code: "invalid_floors_section",
      path: "floors",
      message: formatConfigIssueMessage({ code: "invalid_floors_section" }, locale),
      severity: "error",
    });
    return [];
  }

  const entries: ParsedFloorEntry[] = [];
  const seenFloorIds = new Set<string>();

  for (let idx = 0; idx < rawFloors.length; idx += 1) {
    const rawFloor = rawFloors[idx];
    let parsedFloor: FloorConfig | null = null;
    let overlaySourceIndices: number[] = [];

    const directResult = FloorSchema.safeParse(rawFloor);
    if (directResult.success) {
      parsedFloor = directResult.data;
      overlaySourceIndices = (directResult.data.v2d.overlays ?? []).map((_, ovIdx) => ovIdx);
      if (parsedFloor.quickTiles) {
        const tileIndices = parsedFloor.quickTiles.map((_, tIdx) => tIdx);
        parsedFloor = {
          ...parsedFloor,
          quickTiles: deduplicateQuickTiles(
            parsedFloor.quickTiles,
            idx,
            parsedFloor.id,
            tileIndices,
            locale,
            issues,
          ),
        };
      }
    } else if (isPlainObject(rawFloor)) {
      const floorLabel =
        readOptionalString(rawFloor, "id") ??
        readOptionalString(rawFloor, "name") ??
        String(idx);
      const candidateFloor: Record<string, unknown> = { ...rawFloor };
      let keptIndices: number[] = [];

      if (isPlainObject(rawFloor.v2d) && Array.isArray(rawFloor.v2d.overlays)) {
        const validOverlays: FloorOverlay[] = [];
        const rawOverlays = rawFloor.v2d.overlays;

        for (let ovIdx = 0; ovIdx < rawOverlays.length; ovIdx += 1) {
          const rawOverlay = rawOverlays[ovIdx];
          const ovResult = FloorOverlaySchema.safeParse(rawOverlay);
          if (ovResult.success) {
            validOverlays.push(ovResult.data);
            keptIndices.push(ovIdx);
          } else {
            issues.push({
              code: "invalid_overlay",
              path: `floors[${idx}].v2d.overlays[${ovIdx}]`,
              message: formatConfigIssueMessage(
                {
                  code: "invalid_overlay",
                  id: readOptionalString(rawOverlay, "id"),
                  detail: summarizeZodError(ovResult.error),
                },
                locale,
              ),
              severity: "warning",
            });
          }
        }

        candidateFloor.v2d = {
          ...rawFloor.v2d,
          overlays: validOverlays,
        };
      } else if (isPlainObject(rawFloor.v2d) && Array.isArray(rawFloor.v2d.overlays) === false) {
        keptIndices = [];
      }

      if (rawFloor.environment !== undefined) {
        const envResult = FloorEnvironmentSchema.safeParse(rawFloor.environment);
        if (envResult.success) {
          candidateFloor.environment = envResult.data;
        } else {
          issues.push({
            code: "invalid_floor_environment",
            path: `floors[${idx}].environment`,
            message: formatConfigIssueMessage(
              {
                code: "invalid_floor_environment",
                floorId: floorLabel,
                detail: summarizeZodError(envResult.error),
              },
              locale,
            ),
            severity: "warning",
          });
          delete candidateFloor.environment;
        }
      }

      let quickTileSourceIndices: number[] = [];
      if (rawFloor.quickTiles !== undefined) {
        if (!Array.isArray(rawFloor.quickTiles)) {
          issues.push({
            code: "invalid_quick_tiles_section",
            path: `floors[${idx}].quickTiles`,
            message: formatConfigIssueMessage(
              {
                code: "invalid_quick_tiles_section",
                floorId: floorLabel,
              },
              locale,
            ),
            severity: "warning",
          });
          delete candidateFloor.quickTiles;
        } else {
          const validTiles: QuickTileConfig[] = [];
          for (let tileIdx = 0; tileIdx < rawFloor.quickTiles.length; tileIdx += 1) {
            const rawTile = rawFloor.quickTiles[tileIdx];
            const tileResult = QuickTileSchema.safeParse(rawTile);
            if (tileResult.success) {
              validTiles.push(tileResult.data);
              quickTileSourceIndices.push(tileIdx);
            } else {
              issues.push({
                code: "invalid_quick_tile",
                path: `floors[${idx}].quickTiles[${tileIdx}]`,
                message: formatConfigIssueMessage(
                  {
                    code: "invalid_quick_tile",
                    id: readOptionalString(rawTile, "id") ?? readOptionalString(rawTile, "label"),
                    detail: summarizeZodError(tileResult.error),
                  },
                  locale,
                ),
                severity: "warning",
              });
            }
          }
          candidateFloor.quickTiles = validTiles;
        }
      }

      const retried = FloorSchema.safeParse(candidateFloor);
      if (retried.success) {
        parsedFloor = retried.data;
        overlaySourceIndices =
          isPlainObject(rawFloor.v2d) && Array.isArray(rawFloor.v2d.overlays)
            ? keptIndices
            : (retried.data.v2d.overlays ?? []).map((_, ovIdx) => ovIdx);
        if (parsedFloor.quickTiles) {
          parsedFloor = {
            ...parsedFloor,
            quickTiles: deduplicateQuickTiles(
              parsedFloor.quickTiles,
              idx,
              parsedFloor.id,
              quickTileSourceIndices,
              locale,
              issues,
            ),
          };
        }
      } else {
        issues.push({
          code: "invalid_floor",
          path: `floors[${idx}]`,
          message: formatConfigIssueMessage(
            {
              code: "invalid_floor",
              id: readOptionalString(rawFloor, "id") ?? readOptionalString(rawFloor, "name"),
              detail: summarizeZodError(retried.error),
            },
            locale,
          ),
          severity: "warning",
        });
      }
    } else {
      issues.push({
        code: "invalid_floor",
        path: `floors[${idx}]`,
        message: formatConfigIssueMessage(
          {
            code: "invalid_floor",
            id: readOptionalString(rawFloor, "id") ?? readOptionalString(rawFloor, "name"),
            detail: summarizeZodError(directResult.error),
          },
          locale,
        ),
        severity: "warning",
      });
    }

    if (!parsedFloor) {
      continue;
    }

    if (seenFloorIds.has(parsedFloor.id)) {
      issues.push({
        code: "duplicate_floor_id",
        path: `floors[${idx}].id`,
        message: formatConfigIssueMessage(
          { code: "duplicate_floor_id", id: parsedFloor.id },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    seenFloorIds.add(parsedFloor.id);
    entries.push({
      floor: parsedFloor,
      sourceIndex: idx,
      overlaySourceIndices,
    });
  }

  return entries;
}

function parseEntitiesSection(
  rawEntities: unknown,
  floorIds: ReadonlySet<string>,
  locale: Locale,
  issues: ConfigDiagnosticIssue[],
): { entities: EntityBinding[]; entityIds: Set<string> } {
  if (!Array.isArray(rawEntities)) {
    issues.push({
      code: "invalid_entities_section",
      path: "entities",
      message: formatConfigIssueMessage({ code: "invalid_entities_section" }, locale),
      severity: "warning",
    });
    return { entities: [], entityIds: new Set() };
  }

  const validEntities: EntityBinding[] = [];
  const seenBindingIds = new Set<string>();
  const seenEntityIds = new Set<string>();

  for (let idx = 0; idx < rawEntities.length; idx += 1) {
    const rawEntity = rawEntities[idx];
    const parsed = EntityBindingSchema.safeParse(rawEntity);
    if (!parsed.success) {
      const readableId =
        readOptionalString(rawEntity, "entityId") ??
        readOptionalString(rawEntity, "id") ??
        readOptionalString(rawEntity, "label");
      issues.push({
        code: "invalid_entity",
        path: `entities[${idx}]`,
        message: formatConfigIssueMessage(
          {
            code: "invalid_entity",
            id: readableId,
            detail: summarizeZodError(parsed.error),
          },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    const entity = parsed.data;
    if (seenBindingIds.has(entity.id)) {
      issues.push({
        code: "duplicate_entity_id",
        path: `entities[${idx}].id`,
        message: formatConfigIssueMessage(
          { code: "duplicate_entity_id", id: entity.id },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    if (seenEntityIds.has(entity.entityId)) {
      issues.push({
        code: "duplicate_ha_entity_id",
        path: `entities[${idx}].entityId`,
        message: formatConfigIssueMessage(
          { code: "duplicate_ha_entity_id", entityId: entity.entityId },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    if (!floorIds.has(entity.floorId)) {
      issues.push({
        code: "dangling_entity_floor",
        path: `entities[${idx}].floorId`,
        message: formatConfigIssueMessage(
          {
            code: "dangling_entity_floor",
            entityId: entity.entityId,
            floorId: entity.floorId,
          },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    seenBindingIds.add(entity.id);
    seenEntityIds.add(entity.entityId);
    validEntities.push(entity);
  }

  return { entities: validEntities, entityIds: seenEntityIds };
}

function reconcileFloorOverlays(
  entries: ParsedFloorEntry[],
  entityIds: ReadonlySet<string>,
  locale: Locale,
  issues: ConfigDiagnosticIssue[],
): FloorConfig[] {
  return entries.map(({ floor, sourceIndex, overlaySourceIndices }) => {
    const rawOverlays = floor.v2d.overlays;
    if (!rawOverlays) {
      return floor;
    }

    const seenOverlayIds = new Set<string>();
    const survivingOverlays: FloorOverlay[] = [];

    for (let idx = 0; idx < rawOverlays.length; idx += 1) {
      const overlay = rawOverlays[idx];
      const origOvIdx = overlaySourceIndices[idx] ?? idx;

      if (seenOverlayIds.has(overlay.id)) {
        issues.push({
          code: "duplicate_overlay_id",
          path: `floors[${sourceIndex}].v2d.overlays[${origOvIdx}].id`,
          message: formatConfigIssueMessage(
            {
              code: "duplicate_overlay_id",
              id: overlay.id,
              floorId: floor.id,
            },
            locale,
          ),
          severity: "warning",
        });
        continue;
      }

      if (!entityIds.has(overlay.entityId)) {
        issues.push({
          code: "dangling_overlay_entity",
          path: `floors[${sourceIndex}].v2d.overlays[${origOvIdx}].entityId`,
          message: formatConfigIssueMessage(
            {
              code: "dangling_overlay_entity",
              id: overlay.id,
              entityId: overlay.entityId,
            },
            locale,
          ),
          severity: "warning",
        });
        continue;
      }

      seenOverlayIds.add(overlay.id);
      survivingOverlays.push(overlay);
    }

    return {
      ...floor,
      v2d: {
        ...floor.v2d,
        overlays: survivingOverlays,
      },
    };
  });
}

function parseSummaryWidgetsSection(
  rawWidgets: unknown,
  floorIds: ReadonlySet<string>,
  locale: Locale,
  issues: ConfigDiagnosticIssue[],
): SummaryWidget[] | undefined {
  if (rawWidgets === undefined) {
    return undefined;
  }

  if (!Array.isArray(rawWidgets)) {
    issues.push({
      code: "invalid_summary_section",
      path: "summaryWidgets",
      message: formatConfigIssueMessage({ code: "invalid_summary_section" }, locale),
      severity: "warning",
    });
    return undefined;
  }

  const validWidgets: SummaryWidget[] = [];
  for (let idx = 0; idx < rawWidgets.length; idx += 1) {
    const rawWidget = rawWidgets[idx];
    const parsed = SummaryWidgetSchema.safeParse(rawWidget);
    if (!parsed.success) {
      issues.push({
        code: "invalid_summary_widget",
        path: `summaryWidgets[${idx}]`,
        message: formatConfigIssueMessage(
          {
            code: "invalid_summary_widget",
            id: readOptionalString(rawWidget, "id") ?? readOptionalString(rawWidget, "label"),
            detail: summarizeZodError(parsed.error),
          },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    if (parsed.data.floorId !== undefined && !floorIds.has(parsed.data.floorId)) {
      issues.push({
        code: "dangling_summary_floor",
        path: `summaryWidgets[${idx}].floorId`,
        message: formatConfigIssueMessage(
          {
            code: "dangling_summary_floor",
            id: parsed.data.id,
            floorId: parsed.data.floorId,
          },
          locale,
        ),
        severity: "warning",
      });
      continue;
    }

    validWidgets.push(parsed.data);
  }

  return validWidgets;
}

/**
 * Tolerantly parse an unknown dashboard config payload.
 * Never throws; recovers valid floors/pins/widgets whenever structurally compatible
 * and surfaces structured diagnostics plus schemaVersion warnings.
 */
export function parseDashboardConfigTolerant(
  input: unknown,
  locale: Locale = DEFAULT_LOCALE,
): TolerantConfigResult {
  const issues: ConfigDiagnosticIssue[] = [];

  if (!isPlainObject(input)) {
    issues.push({
      code: "invalid_root",
      path: "",
      message: formatConfigIssueMessage({ code: "invalid_root" }, locale),
      severity: "error",
    });
    return {
      config: null,
      issues,
      schemaVersionWarning: null,
    };
  }

  let schemaVersionWarning: SchemaVersionWarning | null = null;
  if (input.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    const warningMessage = formatUnsupportedSchemaVersion(
      { found: input.schemaVersion, expected: SUPPORTED_SCHEMA_VERSION },
      locale,
    );
    schemaVersionWarning = {
      found: input.schemaVersion,
      expected: SUPPORTED_SCHEMA_VERSION,
      message: warningMessage,
    };
    issues.push({
      code: "unsupported_schema_version",
      path: "schemaVersion",
      message: warningMessage,
      severity: "warning",
    });
  }

  for (const key of Object.keys(input)) {
    if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
      issues.push({
        code: "unknown_top_level_key",
        path: key,
        message: formatConfigIssueMessage({ code: "unknown_top_level_key", key }, locale),
        severity: "warning",
      });
    }
  }

  const dashboard = sanitizeMetadata(input.dashboard, locale, issues);
  const floorEntries = parseFloorsSection(input.floors, locale, issues);
  const floorIds = new Set(floorEntries.map((entry) => entry.floor.id));

  if (dashboard.defaultFloorId !== undefined && !floorIds.has(dashboard.defaultFloorId)) {
    issues.push({
      code: "invalid_default_floor",
      path: "dashboard.defaultFloorId",
      message: formatConfigIssueMessage(
        { code: "invalid_default_floor", floorId: dashboard.defaultFloorId },
        locale,
      ),
      severity: "warning",
    });
    delete dashboard.defaultFloorId;
  }

  if (floorEntries.length === 0) {
    return {
      config: null,
      issues,
      schemaVersionWarning,
    };
  }

  const { entities, entityIds } = parseEntitiesSection(
    input.entities,
    floorIds,
    locale,
    issues,
  );
  const reconciledFloors = reconcileFloorOverlays(floorEntries, entityIds, locale, issues);
  const summaryWidgets = parseSummaryWidgetsSection(
    input.summaryWidgets,
    floorIds,
    locale,
    issues,
  );

  const candidate: DashboardConfig = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    dashboard,
    floors: reconciledFloors,
    entities,
    ...(summaryWidgets !== undefined ? { summaryWidgets } : {}),
  };

  const finalCheck = DashboardConfigSchema.safeParse(candidate);
  if (!finalCheck.success) {
    issues.push({
      code: "invalid_root",
      path: "",
      message: summarizeZodError(finalCheck.error),
      severity: "error",
    });
    return {
      config: null,
      issues,
      schemaVersionWarning,
    };
  }

  return {
    config: finalCheck.data,
    issues,
    schemaVersionWarning,
  };
}
