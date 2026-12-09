import { useEffect, useId, useRef, useState } from "react";
import type { CameraCapabilities, HaEntityState } from "../contracts";
import type { EntityBinding } from "../schema/dashboardConfig";
import { useDashboardStore, useHaClient } from "../state/DashboardContext";
import { resolveEntityKind } from "../state/entityHelpers";
import styles from "./ModalHost.module.css";

function outsideDialogRect(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

type CameraLoadState =
  | { entityId: string; status: "loading"; caps: null }
  | { entityId: string; status: "ready"; caps: CameraCapabilities }
  | { entityId: string; status: "error"; caps: null };

interface EntityModalBodyProps {
  entityId: string;
  binding: EntityBinding | undefined;
  haState: HaEntityState | undefined;
  cameraState: CameraLoadState | null;
  isPending: boolean;
}

function EntityModalBody({
  entityId,
  binding,
  haState,
  cameraState,
  isPending,
}: EntityModalBodyProps) {
  const toggleLight = useDashboardStore((s) => s.toggleLight);
  const callEntityService = useDashboardStore((s) => s.callEntityService);
  const kind = resolveEntityKind(entityId, binding);
  const label = binding?.label ?? entityId;

  if (kind === "camera") {
    const isLoading = !cameraState || cameraState.entityId !== entityId || cameraState.status === "loading";
    const caps = cameraState && cameraState.entityId === entityId ? cameraState.caps : null;

    return (
      <div className={styles.body}>
        <div className={styles.statRow}>
          <span className={styles.statLabel}>Feed Status</span>
          <span className={styles.statValue}>{haState?.state ?? "unknown"}</span>
        </div>
        {isLoading ? (
          <p className={styles.statLabel}>Loading camera capabilities…</p>
        ) : caps?.snapshotUrl ? (
          <div className={styles.cameraFrame}>
            <img
              src={caps.snapshotUrl}
              alt={`${label} snapshot`}
              className={styles.cameraImage}
            />
          </div>
        ) : (
          <p className={styles.statLabel}>No snapshot available</p>
        )}
        {caps && (
          <div className={styles.statRow}>
            <span className={styles.statLabel}>Streams</span>
            <span className={styles.statValue}>{caps.streamTypes.join(", ")}</span>
          </div>
        )}
      </div>
    );
  }

  if (kind === "climate") {
    const currentTemp =
      typeof haState?.attributes.current_temperature === "number"
        ? haState.attributes.current_temperature
        : null;
    const targetTemp =
      typeof haState?.attributes.temperature === "number"
        ? haState.attributes.temperature
        : 22;
    const modes = Array.isArray(haState?.attributes.hvac_modes)
      ? (haState.attributes.hvac_modes as string[])
      : ["off", "cool", "heat", "auto"];

    return (
      <div className={styles.body}>
        <div className={styles.statRow}>
          <span className={styles.statLabel}>Current / Target</span>
          <span className={styles.statValue}>
            {currentTemp !== null ? `${currentTemp}°C` : "—"} / {targetTemp}°C
          </span>
        </div>
        <div className={styles.controlRow}>
          <button
            type="button"
            className={styles.controlButton}
            disabled={isPending}
            aria-busy={isPending}
            onClick={() =>
              void callEntityService(entityId, {
                domain: "climate",
                service: "set_temperature",
                serviceData: { temperature: targetTemp - 1 },
                target: { entity_id: entityId },
              })
            }
          >
            Cooler (-1°C)
          </button>
          <button
            type="button"
            className={styles.controlButton}
            disabled={isPending}
            aria-busy={isPending}
            onClick={() =>
              void callEntityService(entityId, {
                domain: "climate",
                service: "set_temperature",
                serviceData: { temperature: targetTemp + 1 },
                target: { entity_id: entityId },
              })
            }
          >
            Warmer (+1°C)
          </button>
        </div>
        <div className={styles.controlRow}>
          {modes.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={haState?.state === mode}
              disabled={isPending}
              aria-busy={isPending}
              className={`${styles.controlButton} ${
                haState?.state === mode ? styles.controlButtonActive : ""
              }`}
              onClick={() =>
                void callEntityService(entityId, {
                  domain: "climate",
                  service: "set_hvac_mode",
                  serviceData: { hvac_mode: mode },
                  target: { entity_id: entityId },
                })
              }
            >
              {mode}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (kind === "cover") {
    const position =
      typeof haState?.attributes.current_position === "number"
        ? `${haState.attributes.current_position}%`
        : haState?.state ?? "unknown";
    return (
      <div className={styles.body}>
        <div className={styles.statRow}>
          <span className={styles.statLabel}>Position</span>
          <span className={styles.statValue}>{position}</span>
        </div>
        <div className={styles.controlRow}>
          <button
            type="button"
            className={styles.controlButton}
            disabled={isPending}
            aria-busy={isPending}
            onClick={() =>
              void callEntityService(entityId, {
                domain: "cover",
                service: "open_cover",
                target: { entity_id: entityId },
              })
            }
          >
            Open Blinds
          </button>
          <button
            type="button"
            className={styles.controlButton}
            disabled={isPending}
            aria-busy={isPending}
            onClick={() =>
              void callEntityService(entityId, {
                domain: "cover",
                service: "close_cover",
                target: { entity_id: entityId },
              })
            }
          >
            Close Blinds
          </button>
        </div>
      </div>
    );
  }

  const isOn = haState?.state === "on";
  return (
    <div className={styles.body}>
      <div className={styles.statRow}>
        <span className={styles.statLabel}>State</span>
        <span className={styles.statValue}>{haState?.state ?? "unknown"}</span>
      </div>
      {kind === "light" && (
        <div className={styles.controlRow}>
          <button
            type="button"
            aria-pressed={isOn}
            disabled={isPending}
            aria-busy={isPending}
            className={`${styles.controlButton} ${isOn ? styles.controlButtonActive : ""}`}
            onClick={() => void toggleLight(entityId)}
          >
            {isOn ? "Turn Off" : "Turn On"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Singleton native <dialog> modal host governed by modern-web-guidance + Safari 15.6 fallbacks.
 */
export function ModalHost() {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const haClient = useHaClient();
  const config = useDashboardStore((s) => s.config);
  const entities = useDashboardStore((s) => s.entities);
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const activeModal = useDashboardStore((s) => s.activeModal);
  const closeEntityControl = useDashboardStore((s) => s.closeEntityControl);
  const [cameraState, setCameraState] = useState<CameraLoadState | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    if (activeModal) {
      if (!dialog.open) {
        previouslyFocusedRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialog.showModal();
      }
      if (!dialog.contains(document.activeElement)) {
        closeButtonRef.current?.focus();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [activeModal]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleClose = () => {
      // Clear stale returnValue across close cycles (browsers differ on reset)
      dialog.returnValue = "";
      const previousFocus = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      closeEntityControl();
      if (previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };

    dialog.addEventListener("close", handleClose);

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

      return () => {
        dialog.removeEventListener("close", handleClose);
        dialog.removeEventListener("pointerdown", handlePointerDown);
        dialog.removeEventListener("pointerup", handlePointerUp);
      };
    }

    return () => {
      dialog.removeEventListener("close", handleClose);
    };
  }, [closeEntityControl]);

  useEffect(() => {
    if (!activeModal || activeModal.mode !== "camera") {
      setCameraState(null);
      return;
    }

    const targetEntityId = activeModal.entityId;
    let cancelled = false;
    setCameraState({ entityId: targetEntityId, status: "loading", caps: null });

    void haClient
      .getCameraCapabilities(targetEntityId)
      .then((caps) => {
        if (!cancelled) {
          setCameraState({ entityId: targetEntityId, status: "ready", caps });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCameraState({ entityId: targetEntityId, status: "error", caps: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeModal, haClient]);

  const binding = activeModal
    ? config?.entities.find((item) => item.entityId === activeModal.entityId)
    : undefined;
  const haState = activeModal ? entities[activeModal.entityId] : undefined;
  const isPending = activeModal ? Boolean(pendingEntityIds[activeModal.entityId]) : false;
  const title = binding?.label ?? activeModal?.entityId ?? "Entity Control";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className={styles.dialog}
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 id={headingId} className={styles.heading}>
            {title}
          </h1>
          {activeModal && (
            <span className={styles.entityMeta}>{activeModal.entityId}</span>
          )}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          className={styles.closeButton}
          onClick={() => dialogRef.current?.close()}
        >
          Close
        </button>
      </div>

      {activeModal && (
        <EntityModalBody
          entityId={activeModal.entityId}
          binding={binding}
          haState={haState}
          cameraState={cameraState}
          isPending={isPending}
        />
      )}
    </dialog>
  );
}
