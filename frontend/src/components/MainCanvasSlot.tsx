import type { ComponentType } from "react";
import type { ViewportSlotProps } from "../contracts";
import { useDashboardStore } from "../state/DashboardContext";
import { Floorplan2DViewport } from "./Floorplan2DViewport";
import styles from "./MainCanvasSlot.module.css";

export type { ViewportSlotProps };

export interface MainCanvasSlotProps {
  viewport?: ComponentType<ViewportSlotProps>;
}

/**
 * Pluggable main viewport container. Floor selection flows via `ViewportSlotProps`
 * (`activeFloorId`, `onSelectFloor`), while entity bindings, live HA states, and
 * actions come from the shared dashboard store hook (`useDashboardStore`).
 */
export function MainCanvasSlot({ viewport: ViewportComponent }: MainCanvasSlotProps) {
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const setActiveFloor = useDashboardStore((s) => s.setActiveFloor);
  const ResolvedViewport = ViewportComponent ?? Floorplan2DViewport;

  return (
    <main className={styles.slot}>
      <ResolvedViewport activeFloorId={activeFloorId} onSelectFloor={setActiveFloor} />
    </main>
  );
}
