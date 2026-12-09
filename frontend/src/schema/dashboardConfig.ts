import { z } from "zod";

export const EntityKindSchema = z.enum([
  "light",
  "climate",
  "cover",
  "camera",
  "switch",
  "sensor",
]);

export const OverlayBlendModeSchema = z.enum([
  "screen",
  "lighten",
  "plus-lighter",
  "normal",
]);

export const FloorOverlaySchema = z.strictObject({
  id: z.string().min(1),
  entityId: z.string().min(1),
  image: z.string().min(1),
  cropX: z.number().nonnegative(),
  cropY: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  sourceWidth: z.number().positive(),
  sourceHeight: z.number().positive(),
  blendMode: OverlayBlendModeSchema.optional(),
});

export const FloorV2dSchema = z.strictObject({
  baseImage: z.string().min(1),
  floorPlanImage: z.string().min(1).optional(),
  sourceWidth: z.number().positive(),
  sourceHeight: z.number().positive(),
  overlays: z.array(FloorOverlaySchema).optional(),
});

export const FloorEnvironmentSchema = z.strictObject({
  temperatureEntityId: z.string().min(1).optional(),
  humidityEntityId: z.string().min(1).optional(),
  weatherEntityId: z.string().min(1).optional(),
  powerEntityId: z.string().min(1).optional(),
  energyEntityId: z.string().min(1).optional(),
  occupancyEntityIds: z.array(z.string().min(1)).optional(),
});

export const QuickTileKindSchema = z.enum([
  "switch",
  "input_boolean",
  "script",
  "scene",
  "climate",
  "cover",
]);

export const QuickTileSchema = z.strictObject({
  id: z.string().min(1),
  entityId: z.string().min(1),
  label: z.string().min(1),
  kind: QuickTileKindSchema,
  icon: z.string().min(1).optional(),
});

export const FloorSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  order: z.number().int(),
  v2d: FloorV2dSchema,
  v3d: z.record(z.string(), z.unknown()).optional(),
  environment: FloorEnvironmentSchema.optional(),
  quickTiles: z.array(QuickTileSchema).optional(),
});

export const EntityV2dPlacementSchema = z.strictObject({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const EntityViewsSchema = z.strictObject({
  v2d: EntityV2dPlacementSchema.optional(),
  v3d: z.record(z.string(), z.unknown()).optional(),
});

export const EntityBindingSchema = z.strictObject({
  id: z.string().min(1),
  entityId: z.string().min(1),
  floorId: z.string().min(1),
  kind: EntityKindSchema,
  label: z.string().min(1),
  icon: z.string().min(1).optional(),
  quickControl: z.boolean().optional(),
  views: EntityViewsSchema.optional(),
});

export const SummaryWidgetSchema = z.strictObject({
  id: z.string().min(1),
  entityId: z.string().min(1),
  label: z.string().min(1),
  kind: z.string().min(1),
  floorId: z.string().min(1).optional(),
  unit: z.string().min(1).optional(),
});

export const DashboardMetadataSchema = z.strictObject({
  title: z.string().min(1),
  defaultFloorId: z.string().min(1).optional(),
});

const DashboardConfigBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  dashboard: DashboardMetadataSchema,
  floors: z.array(FloorSchema).min(1),
  entities: z.array(EntityBindingSchema),
  summaryWidgets: z.array(SummaryWidgetSchema).optional(),
});

export const DashboardConfigSchema = DashboardConfigBaseSchema.superRefine(
  (config, ctx) => {
    const floorIds = new Set<string>();
    for (let floorIdx = 0; floorIdx < config.floors.length; floorIdx += 1) {
      const floor = config.floors[floorIdx];
      if (floorIds.has(floor.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["floors", floorIdx, "id"],
          message: `Duplicate floor id '${floor.id}'`,
        });
      }
      floorIds.add(floor.id);
    }

    if (
      config.dashboard.defaultFloorId !== undefined &&
      !floorIds.has(config.dashboard.defaultFloorId)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["dashboard", "defaultFloorId"],
        message: `defaultFloorId '${config.dashboard.defaultFloorId}' does not match any floor`,
      });
    }

    const entityBindingIds = new Set<string>();
    const entityIds = new Set<string>();
    for (let idx = 0; idx < config.entities.length; idx += 1) {
      const entity = config.entities[idx];
      if (entityBindingIds.has(entity.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["entities", idx, "id"],
          message: `Duplicate entity id '${entity.id}'`,
        });
      }
      entityBindingIds.add(entity.id);

      if (entityIds.has(entity.entityId)) {
        ctx.addIssue({
          code: "custom",
          path: ["entities", idx, "entityId"],
          message: `Duplicate entityId '${entity.entityId}'`,
        });
      }
      entityIds.add(entity.entityId);

      if (!floorIds.has(entity.floorId)) {
        ctx.addIssue({
          code: "custom",
          path: ["entities", idx, "floorId"],
          message: `Entity '${entity.entityId}' references unknown floorId '${entity.floorId}'`,
        });
      }
    }

    for (let floorIdx = 0; floorIdx < config.floors.length; floorIdx += 1) {
      const overlays = config.floors[floorIdx].v2d.overlays ?? [];
      const overlayIds = new Set<string>();
      for (let ovIdx = 0; ovIdx < overlays.length; ovIdx += 1) {
        const overlay = overlays[ovIdx];
        if (overlayIds.has(overlay.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["floors", floorIdx, "v2d", "overlays", ovIdx, "id"],
            message: `Duplicate overlay id '${overlay.id}' on floor '${config.floors[floorIdx].id}'`,
          });
        }
        overlayIds.add(overlay.id);

        if (!entityIds.has(overlay.entityId)) {
          ctx.addIssue({
            code: "custom",
            path: ["floors", floorIdx, "v2d", "overlays", ovIdx, "entityId"],
            message: `Overlay '${overlay.id}' references unknown entityId '${overlay.entityId}'`,
          });
        }
      }

      const quickTiles = config.floors[floorIdx].quickTiles ?? [];
      const quickTileIds = new Set<string>();
      for (let tileIdx = 0; tileIdx < quickTiles.length; tileIdx += 1) {
        const tile = quickTiles[tileIdx];
        if (quickTileIds.has(tile.id)) {
          ctx.addIssue({
            code: "custom",
            path: ["floors", floorIdx, "quickTiles", tileIdx, "id"],
            message: `Duplicate quick tile id '${tile.id}' on floor '${config.floors[floorIdx].id}'`,
          });
        }
        quickTileIds.add(tile.id);
      }
    }

    for (let idx = 0; idx < (config.summaryWidgets?.length ?? 0); idx += 1) {
      const widget = config.summaryWidgets?.[idx];
      if (widget?.floorId !== undefined && !floorIds.has(widget.floorId)) {
        ctx.addIssue({
          code: "custom",
          path: ["summaryWidgets", idx, "floorId"],
          message: `Summary widget '${widget.id}' references unknown floorId '${widget.floorId}'`,
        });
      }
    }
  },
);

export const FloorAnchorSchema = z.strictObject({
  id: z.string().min(1),
  entityId: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const FloorManifestV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  floorId: z.string().min(1),
  baseImage: z.string().min(1),
  sourceWidth: z.number().positive(),
  sourceHeight: z.number().positive(),
  overlays: z.array(FloorOverlaySchema),
  anchors: z.array(FloorAnchorSchema).optional(),
});

export type EntityKind = z.infer<typeof EntityKindSchema>;
export type OverlayBlendMode = z.infer<typeof OverlayBlendModeSchema>;
export type FloorOverlay = z.infer<typeof FloorOverlaySchema>;
export type FloorV2dConfig = z.infer<typeof FloorV2dSchema>;
export type FloorEnvironment = z.infer<typeof FloorEnvironmentSchema>;
export type QuickTileKind = z.infer<typeof QuickTileKindSchema>;
export type QuickTileConfig = z.infer<typeof QuickTileSchema>;
export type FloorConfig = z.infer<typeof FloorSchema>;
export type EntityV2dPlacement = z.infer<typeof EntityV2dPlacementSchema>;
export type EntityViews = z.infer<typeof EntityViewsSchema>;
export type EntityBinding = z.infer<typeof EntityBindingSchema>;
export type SummaryWidget = z.infer<typeof SummaryWidgetSchema>;
export type DashboardMetadata = z.infer<typeof DashboardMetadataSchema>;
export type DashboardConfig = z.infer<typeof DashboardConfigSchema>;
export type FloorAnchor = z.infer<typeof FloorAnchorSchema>;
export type FloorManifestV1 = z.infer<typeof FloorManifestV1Schema>;

/**
 * Parse and validate an unknown configuration payload against Schema v1.
 */
export function parseDashboardConfig(input: unknown): DashboardConfig {
  return DashboardConfigSchema.parse(input);
}
