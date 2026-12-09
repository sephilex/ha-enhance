import type { ComponentType } from "react";
import { useDashboardStore } from "../state/DashboardContext";
import { Floorplan2DViewport } from "./Floorplan2DViewport";
import styles from "./MainCanvasSlot.module.css";

export interface ViewportSlotProps {
  activeFloorId: string | null;
  onSelectFloor: (floorId: string) => void;
}

export interface MainCanvasSlotProps {
  viewport?: ComponentType<ViewportSlotProps>;
}

/**
 * Pluggable main viewport container sharing floor & entity state with the sidebar.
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
