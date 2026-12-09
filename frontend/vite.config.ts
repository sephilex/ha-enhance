import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { buildHaDevProxy } from "./src/tooling/haDevProxy.ts";

const REPO_ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(
  /\/+$/,
  "",
);

const PLACEHOLDER_TOKEN = "replace-with-long-lived-access-token";

function stripDevHaEnvGuard(env: Record<string, string>): Plugin {
  const candidates = [
    { name: "VITE_HA_TOKEN", value: env.VITE_HA_TOKEN?.trim() ?? "" },
    { name: "VITE_HA_URL", value: env.VITE_HA_URL?.trim() ?? "" },
  ].filter((item) => item.value.length > 0 && item.value !== PLACEHOLDER_TOKEN);

  return {
    name: "ha-enhance-strip-dev-env-guard",
    apply: "build",
    generateBundle(_options, bundle) {
      if (candidates.length === 0) {
        return;
      }
      for (const [fileName, output] of Object.entries(bundle)) {
        const text =
          output.type === "chunk"
            ? output.code
            : typeof output.source === "string"
              ? output.source
              : new TextDecoder().decode(output.source);
        for (const candidate of candidates) {
          if (text.includes(candidate.value)) {
            this.error(
              `Refusing production build: ${candidate.name} leaked into bundle artifact '${fileName}'.`,
            );
          }
        }
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, REPO_ROOT, "");
  const proxyDisabled = env.VITE_HA_DEV_PROXY?.trim().toLowerCase() === "false";

  return {
    envDir: "..",
    plugins: [react(), stripDevHaEnvGuard(env)],
    server: {
      proxy: proxyDisabled ? undefined : buildHaDevProxy(env.VITE_HA_URL),
    },
    ...(command === "build"
      ? {
          define: {
            "import.meta.env.VITE_HA_MODE": JSON.stringify("demo"),
            "import.meta.env.VITE_HA_TOKEN": JSON.stringify(""),
            "import.meta.env.VITE_HA_URL": JSON.stringify(""),
            "import.meta.env.VITE_HA_DEV_PROXY": JSON.stringify("false"),
          },
        }
      : {}),
    build: {
      target: "safari15",
      cssTarget: "safari15",
    },
  };
});
