import { useEffect, useMemo, useState, type ComponentType } from "react";
import { ConnectionBanner } from "./components/ConnectionBanner";
import type { ViewportSlotProps } from "./components/MainCanvasSlot";
import { ModalHost } from "./components/ModalHost";
import { ResponsiveShell } from "./components/ResponsiveShell";
import { ToastHost } from "./components/ToastHost";
import type { ConfigLoader, HaClientAdapter } from "./contracts";
import { DEFAULT_LOCALE, type Locale } from "./i18n/messages";
import { DashboardProvider, useDashboardStore } from "./state/DashboardContext";
import { createDashboardStore } from "./state/createDashboardStore";
import type { OptimisticTimeoutPolicy } from "./state/optimisticEngine";
import styles from "./App.module.css";

export interface AppProps {
  haClient: HaClientAdapter;
  configLoader: ConfigLoader;
  viewport?: ComponentType<ViewportSlotProps>;
  optimisticTimeouts?: OptimisticTimeoutPolicy;
  locale?: Locale;
}

function DashboardShell({ viewport }: { viewport?: ComponentType<ViewportSlotProps> }) {
  const loading = useDashboardStore((s) => s.loading);
  const config = useDashboardStore((s) => s.config);
  const error = useDashboardStore((s) => s.error);

  if (loading && !config) {
    return (
      <main className={styles.stateScreen}>
        <p>Loading smart home dashboard…</p>
      </main>
    );
  }

  if (!config) {
    return (
      <main className={styles.stateScreen}>
        <p role="alert">{error ?? "Unable to load dashboard configuration."}</p>
      </main>
    );
  }

  return (
    <ResponsiveShell
      viewport={viewport}
      overlays={
        <>
          <ConnectionBanner />
          <ModalHost />
          <ToastHost />
          {error && (
            <div role="alert" className={styles.errorBanner}>
              {error}
            </div>
          )}
        </>
      }
    />
  );
}

export default function App({
  haClient,
  configLoader,
  viewport,
  optimisticTimeouts,
  locale,
}: AppProps) {
  // Timeout policy is captured once at mount so inline object literals do not rebuild the store or drop WS.
  const [initialOptions] = useState(() => ({ optimisticTimeouts, locale }));

  const store = useMemo(
    () => createDashboardStore(haClient, configLoader, initialOptions),
    [haClient, configLoader, initialOptions],
  );

  useEffect(() => {
    store.getState().setLocale(locale ?? DEFAULT_LOCALE);
  }, [store, locale]);

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;

    void store.getState().initialize().then((cleanup) => {
      if (cancelled) {
        cleanup();
      } else {
        dispose = cleanup;
      }
    });

    return () => {
      cancelled = true;
      dispose?.();
      void haClient.disconnect();
    };
  }, [store, haClient]);

  return (
    <DashboardProvider store={store} haClient={haClient}>
      <DashboardShell viewport={viewport} />
    </DashboardProvider>
  );
}
