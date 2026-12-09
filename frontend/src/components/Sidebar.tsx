import type { ReactNode } from "react";
import { useDashboardStore } from "../state/DashboardContext";
import {
  ConnectionStatusPill,
  FloorSwitcher,
  QuickControlsSlot,
  SummarySlot,
} from "./ShellSections";
import styles from "./Sidebar.module.css";

export interface SidebarProps {
  headerActions?: ReactNode;
  summarySlot?: ReactNode;
  quickControlsSlot?: ReactNode;
}

/**
 * Persistent left glassmorphism sidebar rendered in landscape desktop/tablet viewports.
 */
export function Sidebar({ headerActions, summarySlot, quickControlsSlot }: SidebarProps) {
  const config = useDashboardStore((s) => s.config);

  if (!config) {
    return null;
  }

  return (
    <aside className={styles.sidebar}>
      <div className={styles.brandBlock}>
        <h1 className={styles.title}>{config.dashboard.title}</h1>
        <div className={styles.headerMeta}>
          <ConnectionStatusPill />
          {headerActions}
        </div>
      </div>

      <FloorSwitcher variant="sidebar" />
      <SummarySlot extra={summarySlot} />
      <QuickControlsSlot extra={quickControlsSlot} />
    </aside>
  );
}
