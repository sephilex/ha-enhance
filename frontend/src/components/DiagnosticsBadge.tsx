import { useMemo } from "react";
import { detectMissingEntities } from "../diagnostics/missingEntities";
import {
  formatDiagnosticsBadgeAriaLabel,
  getDiagnosticsMessages,
} from "../i18n/messages";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./DiagnosticsBadge.module.css";

/**
 * Non-intrusive pill button surfacing total config validation + missing/unavailable entity counts.
 * Renders nothing when total diagnostics count is zero.
 */
export function DiagnosticsBadge() {
  const config = useDashboardStore((s) => s.config);
  const confirmedEntities = useDashboardStore((s) => s.confirmedEntities);
  const hasEntitySnapshot = useDashboardStore((s) => s.hasEntitySnapshot);
  const configDiagnostics = useDashboardStore((s) => s.configDiagnostics);
  const diagnosticsOpen = useDashboardStore((s) => s.diagnosticsOpen);
  const locale = useDashboardStore((s) => s.locale);
  const toggleDiagnostics = useDashboardStore((s) => s.toggleDiagnostics);

  const missingEntities = useMemo(
    () => detectMissingEntities(config, confirmedEntities, hasEntitySnapshot, locale),
    [config, confirmedEntities, hasEntitySnapshot, locale],
  );

  const totalCount = configDiagnostics.length + missingEntities.length;
  if (totalCount === 0) {
    return null;
  }

  const messages = getDiagnosticsMessages(locale);
  const hasSevere =
    configDiagnostics.some((issue) => issue.severity === "error") ||
    missingEntities.some((item) => item.status === "missing");

  return (
    <button
      type="button"
      className={`${styles.badge} ${hasSevere ? styles.badgeDanger : ""}`}
      aria-haspopup="dialog"
      aria-expanded={diagnosticsOpen}
      aria-label={formatDiagnosticsBadgeAriaLabel(totalCount, locale)}
      onClick={toggleDiagnostics}
    >
      <span
        aria-hidden="true"
        className={`${styles.dot} ${hasSevere ? styles.dotDanger : ""}`}
      />
      <span className={styles.label}>{messages.badgeLabel}</span>
      <span className={styles.count}>{totalCount}</span>
    </button>
  );
}
