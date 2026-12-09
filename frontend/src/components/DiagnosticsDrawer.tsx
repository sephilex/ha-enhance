import { useEffect, useId, useMemo, useRef } from "react";
import { detectMissingEntities } from "../diagnostics/missingEntities";
import {
  formatSchemaVersionValue,
  getDiagnosticsMessages,
} from "../i18n/messages";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./DiagnosticsDrawer.module.css";

function outsideDialogRect(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

function DiagnosticsDrawerDialog() {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const headingId = useId();

  const config = useDashboardStore((s) => s.config);
  const confirmedEntities = useDashboardStore((s) => s.confirmedEntities);
  const hasEntitySnapshot = useDashboardStore((s) => s.hasEntitySnapshot);
  const configDiagnostics = useDashboardStore((s) => s.configDiagnostics);
  const schemaVersionWarning = useDashboardStore((s) => s.schemaVersionWarning);
  const locale = useDashboardStore((s) => s.locale);
  const closeDiagnostics = useDashboardStore((s) => s.closeDiagnostics);

  const messages = getDiagnosticsMessages(locale);

  const missingEntities = useMemo(
    () => detectMissingEntities(config, confirmedEntities, hasEntitySnapshot, locale),
    [config, confirmedEntities, hasEntitySnapshot, locale],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const restoreFocus = () => {
      const previous = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (previous && previous.isConnected) {
        previous.focus();
      }
    };

    const handleClose = () => {
      // Clear stale returnValue across close cycles (browsers differ on reset).
      dialog.returnValue = "";
      restoreFocus();
      closeDiagnostics();
    };

    dialog.addEventListener("close", handleClose);

    let detachFallback: (() => void) | undefined;
    if (typeof HTMLDialogElement !== "undefined" && !("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;

      const handlePointerDown = (event: PointerEvent) => {
        pressedOutside = dialog.open && outsideDialogRect(event, dialog);
      };

      const handlePointerUp = (event: PointerEvent) => {
        if (pressedOutside && dialog.open && outsideDialogRect(event, dialog)) {
          dialog.close();
        }
        pressedOutside = false;
      };

      dialog.addEventListener("pointerdown", handlePointerDown);
      dialog.addEventListener("pointerup", handlePointerUp);
      detachFallback = () => {
        dialog.removeEventListener("pointerdown", handlePointerDown);
        dialog.removeEventListener("pointerup", handlePointerUp);
      };
    }

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!dialog.open) {
      dialog.showModal();
    }
    if (!dialog.contains(document.activeElement)) {
      closeButtonRef.current?.focus();
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
      detachFallback?.();
      if (dialog.open) {
        dialog.close();
      }
      restoreFocus();
    };
  }, [closeDiagnostics]);

  const isClean =
    schemaVersionWarning === null &&
    configDiagnostics.length === 0 &&
    missingEntities.length === 0;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className={styles.drawer}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className={styles.header}>
        <h1 id={headingId} className={styles.heading}>
          {messages.drawerTitle}
        </h1>
        <button
          ref={closeButtonRef}
          type="button"
          className={styles.closeButton}
          onClick={() => dialogRef.current?.close()}
        >
          {messages.closeLabel}
        </button>
      </div>

      <div className={styles.body}>
        {isClean ? (
          <p className={styles.emptyState}>{messages.noIssuesMessage}</p>
        ) : (
          <>
            {schemaVersionWarning && (
              <section className={styles.section}>
                <h2 className={styles.sectionHeading}>{messages.schemaVersionSectionTitle}</h2>
                <div className={styles.versionCard}>
                  <p className={styles.versionMessage}>{schemaVersionWarning.message}</p>
                  <div className={styles.versionMeta}>
                    <span>
                      {messages.foundVersionLabel}:{" "}
                      <code>{formatSchemaVersionValue(schemaVersionWarning.found, locale)}</code>
                    </span>
                    <span>
                      {messages.expectedVersionLabel}:{" "}
                      <code>v{schemaVersionWarning.expected}</code>
                    </span>
                  </div>
                </div>
              </section>
            )}

            <section className={styles.section}>
              <h2 className={styles.sectionHeading}>
                {messages.configIssuesSectionTitle} ({configDiagnostics.length})
              </h2>
              {configDiagnostics.length === 0 ? (
                <p className={styles.sectionEmpty}>{messages.noConfigIssuesMessage}</p>
              ) : (
                <ul role="list" className={styles.issueList}>
                  {configDiagnostics.map((issue, idx) => (
                    <li
                      key={`${issue.code}-${issue.path}-${idx}`}
                      className={`${styles.issueCard} ${
                        issue.severity === "error" ? styles.issueCardError : ""
                      }`}
                    >
                      <div className={styles.issueMetaRow}>
                        <code className={styles.codeBadge}>{issue.code}</code>
                        <code className={styles.pathTag}>
                          {issue.path || messages.pathRootLabel}
                        </code>
                      </div>
                      <p className={styles.issueMessage}>{issue.message}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className={styles.section}>
              <h2 className={styles.sectionHeading}>
                {messages.missingEntitiesSectionTitle} ({missingEntities.length})
              </h2>
              {missingEntities.length === 0 ? (
                <p className={styles.sectionEmpty}>{messages.noMissingEntitiesMessage}</p>
              ) : (
                <ul role="list" className={styles.issueList}>
                  {missingEntities.map((item) => (
                    <li
                      key={`${item.source}-${item.entityId}`}
                      className={`${styles.issueCard} ${
                        item.status === "missing" ? styles.issueCardError : ""
                      }`}
                    >
                      <div className={styles.issueMetaRow}>
                        <span className={styles.entityLabel}>{item.label}</span>
                        <span
                          className={`${styles.statusBadge} ${
                            item.status === "missing"
                              ? styles.statusBadgeMissing
                              : styles.statusBadgeUnavailable
                          }`}
                        >
                          {item.status === "missing"
                            ? messages.statusMissingLabel
                            : messages.statusUnavailableLabel}
                        </span>
                      </div>
                      <div className={styles.entityDetailsRow}>
                        <code className={styles.pathTag}>{item.entityId}</code>
                        {item.floorId && (
                          <span className={styles.floorTag}>{item.floorId}</span>
                        )}
                        <span className={styles.sourceTag}>
                          {item.source === "summaryWidget"
                            ? messages.sourceSummaryWidgetLabel
                            : messages.sourceEntityLabel}
                        </span>
                      </div>
                      <p className={styles.issueMessage}>{item.message}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </dialog>
  );
}

/**
 * Native <dialog> diagnostics drawer mounted only while open so ModalHost remains singleton when closed.
 */
export function DiagnosticsDrawer() {
  const diagnosticsOpen = useDashboardStore((s) => s.diagnosticsOpen);

  if (!diagnosticsOpen) {
    return null;
  }

  return <DiagnosticsDrawerDialog />;
}
