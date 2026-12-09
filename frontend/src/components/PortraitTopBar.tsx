import type { ReactNode } from "react";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./PortraitTopBar.module.css";
import { ConnectionStatusPill, FloorSwitcher } from "./ShellSections";

export interface PortraitTopBarProps {
  headerActions?: ReactNode;
}

/**
 * Compact dark glass top bar for portrait and narrow viewports with horizontal floor pills.
 */
export function PortraitTopBar({ headerActions }: PortraitTopBarProps) {
  const config = useDashboardStore((s) => s.config);

  if (!config) {
    return null;
  }

  return (
    <header className={styles.topBar}>
      <div className={styles.headerRow}>
        <h1 className={styles.title}>{config.dashboard.title}</h1>
        <div className={styles.actions}>
          <ConnectionStatusPill />
          {headerActions}
        </div>
      </div>
      <FloorSwitcher variant="pills" />
    </header>
  );
}
