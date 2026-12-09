import { useEffect, useMemo, useRef, type ComponentType } from "react";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { MainCanvasSlot, type ViewportSlotProps } from "./components/MainCanvasSlot";
import { ModalHost } from "./components/ModalHost";
import { Sidebar } from "./components/Sidebar";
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
    <div className={styles.shell}>
      <Sidebar />
      <MainCanvasSlot viewport={viewport} />
      <ConnectionBanner />
      <ModalHost />
      <ToastHost />
      {error && (
        <div role="alert" className={styles.errorBanner}>
          {error}
        </div>
      )}
    </div>
  );
}

export default function App({
  haClient,
  configLoader,
  viewport,
  optimisticTimeouts,
  locale,
}: AppProps) {
  const initialTimeoutsRef = useRef(optimisticTimeouts);
  const initialLocaleRef = useRef(locale);
  initialTimeoutsRef.current = optimisticTimeouts;
  initialLocaleRef.current = locale;

  const store = useMemo(
    () =>
      createDashboardStore(haClient, configLoader, {
        optimisticTimeouts: initialTimeoutsRef.current,
        locale: initialLocaleRef.current,
      }),
    [haClient, configLoader],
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
