import { getDiagnosticsMessages } from "../i18n/messages";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./SchemaVersionBanner.module.css";

/**
 * Non-blocking alert banner displayed when configuration schemaVersion does not match v1.
 * Allows inspecting full tolerant-parse diagnostics while compatible sections continue rendering.
 */
export function SchemaVersionBanner() {
  const schemaVersionWarning = useDashboardStore((s) => s.schemaVersionWarning);
  const locale = useDashboardStore((s) => s.locale);
  const openDiagnostics = useDashboardStore((s) => s.openDiagnostics);

  if (schemaVersionWarning === null) {
    return null;
  }

  const messages = getDiagnosticsMessages(locale);

  return (
    <div className={styles.bannerRegion}>
      <div role="alert" className={styles.banner}>
        <span aria-hidden="true" className={styles.indicator} />
        <div className={styles.content}>
          <span className={styles.title}>{messages.schemaBannerTitle}</span>
          <span className={styles.message}>{schemaVersionWarning.message}</span>
        </div>
        <button
          type="button"
          className={styles.inspectButton}
          onClick={openDiagnostics}
        >
          {messages.inspectDiagnosticsLabel}
        </button>
      </div>
    </div>
  );
}
