import { z } from "zod";

export const EntityKindSchema = z.enum([
  "light",
  "climate",
  "cover",
  "camera",
  "switch",
  "sensor",
]);

export const FloorOverlaySchema = z.object({
  id: z.string().min(1),
  entityId: z.string().min(1),
  image: z.string().min(1),
  cropX: z.number().nonnegative(),
  cropY: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
  sourceWidth: z.number().positive(),
  sourceHeight: z.number().positive(),
  blendMode: z.string().min(1).optional(),
});

export const FloorV2dSchema = z.object({
  baseImage: z.string().min(1),
  floorPlanImage: z.string().min(1).optional(),
  sourceWidth: z.number().positive(),
  sourceHeight: z.number().positive(),
  overlays: z.array(FloorOverlaySchema).optional(),
});

export const FloorSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  order: z.number().int(),
  v2d: FloorV2dSchema,
  v3d: z.record(z.string(), z.unknown()).optional(),
});

export const EntityV2dPlacementSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const EntityViewsSchema = z.object({
  v2d: EntityV2dPlacementSchema.optional(),
  v3d: z.record(z.string(), z.unknown()).optional(),
});

export const EntityBindingSchema = z.object({
  id: z.string().min(1),
  entityId: z.string().min(1),
  floorId: z.string().min(1),
  kind: EntityKindSchema,
  label: z.string().min(1),
  icon: z.string().min(1).optional(),
  quickControl: z.boolean().optional(),
  views: EntityViewsSchema.optional(),
});

export const SummaryWidgetSchema = z.object({
  id: z.string().min(1),
  entityId: z.string().min(1),
  label: z.string().min(1),
  kind: z.string().min(1),
  floorId: z.string().min(1).optional(),
  unit: z.string().min(1).optional(),
});

export const DashboardMetadataSchema = z.object({
  title: z.string().min(1),
  defaultFloorId: z.string().min(1).optional(),
});

export const DashboardConfigSchema = z.object({
  schemaVersion: z.literal(1),
  dashboard: DashboardMetadataSchema,
  floors: z.array(FloorSchema).min(1),
  entities: z.array(EntityBindingSchema),
  summaryWidgets: z.array(SummaryWidgetSchema).optional(),
});

export const FloorAnchorSchema = z.object({
  id: z.string().min(1),
  entityId: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

export const FloorManifestV1Schema = z.object({
  schemaVersion: z.literal(1),
  floorId: z.string().min(1),
  baseImage: z.string().min(1),
  sourceWidth: z.number().positive(),
  sourceHeight: z.number().positive(),
  overlays: z.array(FloorOverlaySchema),
  anchors: z.array(FloorAnchorSchema).optional(),
});

export type EntityKind = z.infer<typeof EntityKindSchema>;
export type FloorOverlay = z.infer<typeof FloorOverlaySchema>;
export type FloorV2dConfig = z.infer<typeof FloorV2dSchema>;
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
