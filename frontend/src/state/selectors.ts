import type { DashboardConfig, EntityBinding, FloorConfig } from "../schema/dashboardConfig";

export interface ActiveFloorState {
  floors: FloorConfig[];
  activeFloor: FloorConfig | null;
  floorEntities: EntityBinding[];
}

/**
 * Resolve sorted floors, active floor, and active floor entity bindings from dashboard config.
 */
export function resolveActiveFloorState(
  config: DashboardConfig | null,
  activeFloorId: string | null,
): ActiveFloorState {
  if (!config) {
    return { floors: [], activeFloor: null, floorEntities: [] };
  }
  const floors = [...config.floors].sort((a, b) => a.order - b.order);
  const activeFloor = floors.find((floor) => floor.id === activeFloorId) ?? floors[0] ?? null;
  const floorEntities = activeFloor
    ? config.entities.filter((entity) => entity.floorId === activeFloor.id)
    : [];
  return { floors, activeFloor, floorEntities };
}
