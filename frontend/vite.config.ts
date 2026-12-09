import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { buildHaDevProxy } from "./src/tooling/haDevProxy.ts";

const REPO_ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(
  /\/+$/,
  "",
);

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, REPO_ROOT, "");

  return {
    envDir: "..",
    plugins: [react()],
    server: {
      proxy: buildHaDevProxy(env.VITE_HA_URL),
    },
    ...(command === "build"
      ? {
          define: {
            "import.meta.env.VITE_HA_TOKEN": JSON.stringify(""),
          },
        }
      : {}),
    build: {
      target: "safari15",
      cssTarget: "safari15",
    },
  };
});
