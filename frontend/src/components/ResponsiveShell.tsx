import type { ComponentType, ReactNode } from "react";
import type { ViewportSlotProps } from "../contracts";
import { useLayoutMode } from "../hooks/useLayoutMode";
import { MainCanvasSlot } from "./MainCanvasSlot";
import { PortraitBottomDrawer } from "./PortraitBottomDrawer";
import { PortraitTopBar } from "./PortraitTopBar";
import styles from "./ResponsiveShell.module.css";
import { Sidebar } from "./Sidebar";

export interface ResponsiveShellProps {
  viewport?: ComponentType<ViewportSlotProps>;
  topBanner?: ReactNode;
  headerActions?: ReactNode;
  summarySlot?: ReactNode;
  quickControlsSlot?: ReactNode;
  overlays?: ReactNode;
}

/**
 * Adaptive dashboard shell switching cleanly between persistent landscape sidebar
 * and mobile/portrait top bar + bottom drawer while keeping one active navigation tree.
 */
export function ResponsiveShell({
  viewport,
  topBanner,
  headerActions,
  summarySlot,
  quickControlsSlot,
  overlays,
}: ResponsiveShellProps) {
  const layoutMode = useLayoutMode();
  const isPortrait = layoutMode === "portrait";

  return (
    <div
      className={`${styles.shell} ${isPortrait ? styles.shellPortrait : styles.shellLandscape}`}
      data-layout-mode={layoutMode}
    >
      {isPortrait ? (
        <PortraitTopBar headerActions={headerActions} />
      ) : (
        <Sidebar
          headerActions={headerActions}
          summarySlot={summarySlot}
          quickControlsSlot={quickControlsSlot}
        />
      )}

      <div className={styles.mainColumn}>
        {topBanner && <div className={styles.topBannerRegion}>{topBanner}</div>}
        <MainCanvasSlot viewport={viewport} />
      </div>

      {isPortrait && (
        <PortraitBottomDrawer
          summarySlot={summarySlot}
          quickControlsSlot={quickControlsSlot}
        />
      )}

      {overlays}
    </div>
  );
}
