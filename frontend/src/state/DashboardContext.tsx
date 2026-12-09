import { createContext, useContext, type ReactNode } from "react";
import { useStore } from "zustand";
import type { HaClientAdapter } from "../contracts";
import type { DashboardStore, DashboardStoreState } from "./createDashboardStore";

interface DashboardContextValue {
  store: DashboardStore;
  haClient: HaClientAdapter;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);

export interface DashboardProviderProps {
  store: DashboardStore;
  haClient: HaClientAdapter;
  children: ReactNode;
}

export function DashboardProvider({ store, haClient, children }: DashboardProviderProps) {
  return (
    <DashboardContext.Provider value={{ store, haClient }}>
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboardStore<T>(selector: (state: DashboardStoreState) => T): T {
  const ctx = useContext(DashboardContext);
  if (!ctx) {
    throw new Error("useDashboardStore must be used inside <DashboardProvider>");
  }
  return useStore(ctx.store, selector);
}

export function useHaClient(): HaClientAdapter {
  const ctx = useContext(DashboardContext);
  if (!ctx) {
    throw new Error("useHaClient must be used inside <DashboardProvider>");
  }
  return ctx.haClient;
}
