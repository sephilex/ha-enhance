import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type FocusEvent,
} from "react";
import { getUiMessages } from "../i18n/messages";
import { useDashboardStore } from "../state/DashboardContext";
import type { ToastNotification } from "../state/createDashboardStore";
import styles from "./ToastHost.module.css";

const DEFAULT_AUTO_DISMISS_MS = 8000;

type PopoverStackElement = HTMLDivElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

type DocumentWithAriaNotify = Document & {
  ariaNotify?: (message: string) => void;
};

interface ToastItemProps {
  toast: ToastNotification;
  closeLabel: string;
  autoDismissMs: number;
  supportsAriaNotify: boolean;
  registerCloseButton: (id: string, el: HTMLButtonElement | null) => void;
  registerToastElement: (id: string, el: HTMLDivElement | null) => void;
  onDismiss: (id: string, triggeredByUser: boolean) => void;
}

function getSeverityClass(severity: ToastNotification["severity"]): string {
  switch (severity) {
    case "error":
      return styles.toastError;
    case "warning":
      return styles.toastWarning;
    case "info":
      return styles.toastInfo;
  }
}

function ToastItem({
  toast,
  closeLabel,
  autoDismissMs,
  supportsAriaNotify,
  registerCloseButton,
  registerToastElement,
  onDismiss,
}: ToastItemProps) {
  const messageId = useId();
  const remainingMsRef = useRef(autoDismissMs);
  const startedAtRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusInsideRef = useRef(false);
  const pointerInsideRef = useRef(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const clearAutoTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const pauseAutoTimer = () => {
    if (timerRef.current !== null) {
      clearAutoTimer();
      if (startedAtRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
        startedAtRef.current = null;
      }
    }
  };

  const startAutoTimer = () => {
    if (autoDismissMs <= 0 || timerRef.current !== null) {
      return;
    }
    if (focusInsideRef.current || pointerInsideRef.current) {
      return;
    }
    const delay = Math.max(0, remainingMsRef.current);
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      startedAtRef.current = null;
      onDismissRef.current(toast.id, false);
    }, delay);
  };

  useEffect(() => {
    startAutoTimer();
    return () => {
      clearAutoTimer();
    };
  }, [toast.id, autoDismissMs]);

  const handleFocus = () => {
    focusInsideRef.current = true;
    pauseAutoTimer();
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      focusInsideRef.current = false;
      startAutoTimer();
    }
  };

  const handleMouseEnter = () => {
    pointerInsideRef.current = true;
    pauseAutoTimer();
  };

  const handleMouseLeave = () => {
    pointerInsideRef.current = false;
    startAutoTimer();
  };

  return (
    <div
      ref={(el) => registerToastElement(toast.id, el)}
      role={supportsAriaNotify ? "group" : "alert"}
      aria-labelledby={supportsAriaNotify ? messageId : undefined}
      className={`${styles.toast} ${getSeverityClass(toast.severity)}`}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <p id={messageId} className={styles.message}>
        {toast.message}
      </p>
      <button
        ref={(el) => registerCloseButton(toast.id, el)}
        type="button"
        className={styles.closeButton}
        aria-describedby={messageId}
        onClick={() => onDismiss(toast.id, true)}
      >
        {closeLabel}
      </button>
    </div>
  );
}

export interface ToastHostProps {
  autoDismissMs?: number;
}

/**
 * Accessible toast stack host using popover="manual" (progressive enhancement),
 * ariaNotify() when available (with role="alert" live-region fallback on Safari 15.6 / older browsers),
 * focus-paused auto-dismiss, and focus restoration.
 */
export function ToastHost({ autoDismissMs = DEFAULT_AUTO_DISMISS_MS }: ToastHostProps) {
  const toasts = useDashboardStore((s) => s.toasts);
  const locale = useDashboardStore((s) => s.locale);
  const dismissToast = useDashboardStore((s) => s.dismissToast);
  const messages = getUiMessages(locale);

  const regionRef = useRef<HTMLDivElement | null>(null);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const popoverOpenRef = useRef(false);
  const closeButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const toastElementsRef = useRef(new Map<string, HTMLDivElement>());
  const announcedIdsRef = useRef(new Set<string>());
  const lastExternalFocusRef = useRef<HTMLElement | null>(null);
  const pendingFocusTargetRef = useRef<
    | { kind: "toast"; id: string }
    | { kind: "external" }
    | null
  >(null);

  useEffect(() => {
    const handleFocusIn = (event: globalThis.FocusEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        regionRef.current &&
        !regionRef.current.contains(target)
      ) {
        lastExternalFocusRef.current = target;
      }
    };

    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, []);

  useEffect(() => {
    if (
      toasts.length > 0 &&
      !lastExternalFocusRef.current &&
      document.activeElement instanceof HTMLElement &&
      regionRef.current &&
      !regionRef.current.contains(document.activeElement)
    ) {
      lastExternalFocusRef.current = document.activeElement;
    }

    const activeIds = new Set(toasts.map((t) => t.id));
    for (const id of announcedIdsRef.current) {
      if (!activeIds.has(id)) {
        announcedIdsRef.current.delete(id);
      }
    }

    const docWithAriaNotify = document as DocumentWithAriaNotify;
    for (const toast of toasts) {
      if (!announcedIdsRef.current.has(toast.id)) {
        announcedIdsRef.current.add(toast.id);
        if (typeof docWithAriaNotify.ariaNotify === "function") {
          docWithAriaNotify.ariaNotify(toast.message);
        }
      }
    }
  }, [toasts]);

  useEffect(() => {
    const stack = stackRef.current as PopoverStackElement | null;
    if (!stack) {
      return;
    }

    const supportsPopover =
      typeof HTMLElement !== "undefined" &&
      "popover" in HTMLElement.prototype &&
      typeof stack.showPopover === "function" &&
      typeof stack.hidePopover === "function";

    if (!supportsPopover) {
      return;
    }

    try {
      const isOpen = stack.matches(":popover-open") || popoverOpenRef.current;
      if (toasts.length > 0 && !isOpen) {
        stack.showPopover?.();
        popoverOpenRef.current = true;
      } else if (toasts.length === 0 && isOpen) {
        stack.hidePopover?.();
        popoverOpenRef.current = false;
      }
    } catch {
      popoverOpenRef.current = false;
    }
  }, [toasts.length]);

  useLayoutEffect(() => {
    const target = pendingFocusTargetRef.current;
    if (!target) {
      return;
    }
    pendingFocusTargetRef.current = null;

    if (target.kind === "toast") {
      const nextBtn = closeButtonsRef.current.get(target.id);
      if (nextBtn && nextBtn.isConnected) {
        nextBtn.focus();
        return;
      }
    }

    const prior = lastExternalFocusRef.current;
    if (prior && prior.isConnected) {
      prior.focus();
    }
  }, [toasts]);

  const registerCloseButton = (id: string, el: HTMLButtonElement | null) => {
    if (el) {
      closeButtonsRef.current.set(id, el);
    } else {
      closeButtonsRef.current.delete(id);
    }
  };

  const registerToastElement = (id: string, el: HTMLDivElement | null) => {
    if (el) {
      toastElementsRef.current.set(id, el);
    } else {
      toastElementsRef.current.delete(id);
    }
  };

  const handleDismiss = (id: string, triggeredByUser: boolean) => {
    if (triggeredByUser) {
      const toastEl = toastElementsRef.current.get(id);
      const heldFocus = toastEl?.contains(document.activeElement) ?? false;
      if (heldFocus) {
        const idx = toasts.findIndex((item) => item.id === id);
        const remaining = toasts.filter((item) => item.id !== id);
        if (remaining.length > 0 && idx !== -1) {
          const nextToast = remaining[Math.min(idx, remaining.length - 1)];
          pendingFocusTargetRef.current = { kind: "toast", id: nextToast.id };
        } else {
          pendingFocusTargetRef.current = { kind: "external" };
        }
      }
    }
    dismissToast(id);
  };

  const supportsAriaNotify =
    typeof document !== "undefined" &&
    typeof (document as DocumentWithAriaNotify).ariaNotify === "function";

  return (
    <div
      ref={regionRef}
      role="region"
      aria-label={messages.notificationsRegionLabel}
      className={styles.region}
    >
      <div
        ref={stackRef}
        className={`${styles.stack} ${toasts.length === 0 ? styles.stackEmpty : ""}`}
        style={toasts.length > 0 ? { display: "flex" } : undefined}
        {...({ popover: "manual" } as Record<string, string>)}
      >
        {toasts.map((toast) => (
          <ToastItem
            key={toast.id}
            toast={toast}
            closeLabel={messages.closeLabel}
            autoDismissMs={autoDismissMs}
            supportsAriaNotify={supportsAriaNotify}
            registerCloseButton={registerCloseButton}
            registerToastElement={registerToastElement}
            onDismiss={handleDismiss}
          />
        ))}
      </div>
    </div>
  );
}
