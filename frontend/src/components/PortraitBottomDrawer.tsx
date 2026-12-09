import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useDashboardStore } from "../state/DashboardContext";
import { resolveActiveFloorState } from "../state/selectors";
import styles from "./PortraitBottomDrawer.module.css";
import { QuickControlsSlot, SummarySlot } from "./ShellSections";

export interface PortraitBottomDrawerProps {
  summarySlot?: ReactNode;
  quickControlsSlot?: ReactNode;
}

/**
 * Expandable bottom quick-control drawer for portrait/mobile screens.
 * Uses a semantic section + backdrop button instead of <dialog> so ModalHost remains the singleton modal.
 */
export function PortraitBottomDrawer({
  summarySlot,
  quickControlsSlot,
}: PortraitBottomDrawerProps) {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const isModalOpen = useDashboardStore((s) => Boolean(s.activeModal));

  const [open, setOpen] = useState(false);
  const panelId = useId();
  const toggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const shouldRestoreFocusRef = useRef(false);

  const closeDrawer = useCallback((restoreFocus: boolean) => {
    shouldRestoreFocusRef.current = restoreFocus;
    setOpen(false);
  }, []);

  useLayoutEffect(() => {
    if (!open && shouldRestoreFocusRef.current) {
      shouldRestoreFocusRef.current = false;
      toggleButtonRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open || isModalOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      if (document.querySelector("dialog[open]")) {
        return;
      }
      event.preventDefault();
      closeDrawer(true);
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, isModalOpen, closeDrawer]);

  if (!config) {
    return null;
  }

  const { activeFloor, floorEntities } = resolveActiveFloorState(config, activeFloorId);

  return (
    <>
      {open && (
        <button
          type="button"
          className={styles.backdrop}
          aria-label="Dismiss quick controls"
          onClick={() => closeDrawer(true)}
        />
      )}
      <section
        aria-label="Quick controls drawer"
        data-drawer-open={open ? "true" : "false"}
        className={styles.drawer}
      >
        <div className={styles.handleBar}>
          <div className={styles.summaryMeta}>
            <span className={styles.floorName}>{activeFloor?.name ?? "Devices"}</span>
            <span className={styles.deviceCount}>
              {floorEntities.length} {floorEntities.length === 1 ? "device" : "devices"}
            </span>
          </div>
          <button
            ref={toggleButtonRef}
            type="button"
            className={styles.toggleButton}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => {
              if (open) {
                closeDrawer(false);
              } else {
                setOpen(true);
              }
            }}
          >
            <span>Quick controls</span>
            <span aria-hidden="true" className={styles.chevron}>
              {open ? "▾" : "▴"}
            </span>
          </button>
        </div>

        <div id={panelId} className={styles.panel} hidden={!open}>
          {open && (
            <div className={styles.panelContent}>
              <SummarySlot extra={summarySlot} />
              <QuickControlsSlot extra={quickControlsSlot} />
            </div>
          )}
        </div>
      </section>
    </>
  );
}
