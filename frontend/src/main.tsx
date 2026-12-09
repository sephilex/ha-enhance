import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import App from "./App";
import { createAppHaClient } from "./adapters/createHaClient";
import { HttpConfigLoader } from "./adapters/httpConfigLoader";
import { LiveHaClient } from "./adapters/liveHaClient";
import type { ConfigLoader, HaClientAdapter } from "./contracts";
import { DemoConfigLoader, createDemoHaClient } from "./demo/demoConfigLoader";

function createAppRuntime(): { haClient: HaClientAdapter; configLoader: ConfigLoader } {
  const demoConfigLoader = new DemoConfigLoader(import.meta.env.BASE_URL);
  const rawMode = import.meta.env.VITE_HA_MODE?.trim().toLowerCase() ?? "";

  try {
    const haClient = createAppHaClient({
      env: {
        DEV: import.meta.env.DEV,
        VITE_HA_MODE: import.meta.env.VITE_HA_MODE,
        VITE_HA_URL: import.meta.env.VITE_HA_URL,
        VITE_HA_TOKEN: import.meta.env.VITE_HA_TOKEN,
        VITE_HA_DEV_PROXY: import.meta.env.VITE_HA_DEV_PROXY,
      },
      configLoader: demoConfigLoader,
      runtimeOrigin: window.location.origin,
    });

    if (rawMode === "oauth" && haClient instanceof LiveHaClient) {
      return {
        haClient,
        configLoader: new HttpConfigLoader({
          baseUrl: "",
          getAccessToken: (opts) => haClient.getAccessToken(opts),
        }),
      };
    }

    return {
      haClient,
      configLoader: demoConfigLoader,
    };
  } catch (err) {
    console.error("Falling back to Demo HA client:", err);
    return {
      haClient: createDemoHaClient(demoConfigLoader),
      configLoader: demoConfigLoader,
    };
  }
}

const { haClient, configLoader } = createAppRuntime();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <App haClient={haClient} configLoader={configLoader} />
  </StrictMode>,
);
