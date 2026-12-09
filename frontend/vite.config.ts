import { defineConfig, loadEnv, type Plugin, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { buildHaDevProxy } from "./src/tooling/haDevProxy.ts";

interface NodeFsLike {
  existsSync(target: string): boolean;
  readdirSync(dir: string): string[];
  rmSync(target: string, options: { recursive: boolean; force: boolean }): void;
  statSync(target: string): { isDirectory(): boolean };
}

interface NodePathLike {
  join(...paths: string[]): string;
  resolve(...paths: string[]): string;
}

const REPO_ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(
  /\/+$/,
  "",
);

const PLACEHOLDER_TOKEN = "replace-with-long-lived-access-token";

async function loadNodeFsAndPath(): Promise<{ fs: NodeFsLike; path: NodePathLike }> {
  const [fsMod, pathMod] = await Promise.all([
    import(/* @vite-ignore */ ["node", "fs"].join(":")),
    import(/* @vite-ignore */ ["node", "path"].join(":")),
  ]);
  return {
    fs: fsMod as NodeFsLike,
    path: pathMod as NodePathLike,
  };
}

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

async function createHaBundleHygienePlugin(): Promise<Plugin> {
  const { fs, path } = await loadNodeFsAndPath();
  let resolvedOutDir = "";

  const assertCleanArtifacts = (dir: string) => {
    if (!fs.existsSync(dir)) {
      return;
    }
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith(".")) {
        throw new Error(`Forbidden dotfile/dotdir '${entry}' emitted in HA bundle output`);
      }
      if (entry.endsWith(".map")) {
        throw new Error(`Forbidden sourcemap '${entry}' emitted in HA bundle output`);
      }
      const fullPath = path.join(dir, entry);
      if (fs.statSync(fullPath).isDirectory()) {
        assertCleanArtifacts(fullPath);
      }
    }
  };

  return {
    name: "ha-enhance-bundle-hygiene",
    apply: "build",
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    buildStart() {
      if (!resolvedOutDir || !fs.existsSync(resolvedOutDir)) {
        return;
      }
      for (const target of ["assets", "icons", "demo", "index.html", "manifest.webmanifest"]) {
        fs.rmSync(path.join(resolvedOutDir, target), { recursive: true, force: true });
      }
    },
    closeBundle() {
      if (!resolvedOutDir || !fs.existsSync(resolvedOutDir)) {
        return;
      }
      fs.rmSync(path.join(resolvedOutDir, "demo"), { recursive: true, force: true });
      assertCleanArtifacts(resolvedOutDir);
    },
  };
}

export default defineConfig(async ({ command, mode }) => {
  const env = loadEnv(mode, REPO_ROOT, "");
  const proxyDisabled = env.VITE_HA_DEV_PROXY?.trim().toLowerCase() === "false";
  const isHaBuild = command === "build" && mode === "ha";

  const plugins: PluginOption[] = [react(), stripDevHaEnvGuard(env)];
  if (isHaBuild) {
    plugins.push(await createHaBundleHygienePlugin());
  }

  return {
    envDir: "..",
    base: isHaBuild ? "/ha-enhance/" : "/",
    plugins,
    server: {
      proxy: proxyDisabled ? undefined : buildHaDevProxy(env.VITE_HA_URL),
    },
    ...(command === "build"
      ? {
          define: {
            "import.meta.env.VITE_HA_MODE": JSON.stringify(isHaBuild ? "oauth" : "demo"),
            "import.meta.env.VITE_HA_TOKEN": JSON.stringify(""),
            "import.meta.env.VITE_HA_URL": JSON.stringify(""),
            "import.meta.env.VITE_HA_DEV_PROXY": JSON.stringify("false"),
          },
        }
      : {}),
    build: {
      ...(isHaBuild
        ? {
            outDir: "../custom_components/ha_enhance/www",
            emptyOutDir: false,
          }
        : {}),
      target: "safari15",
      cssTarget: "safari15",
    },
  };
});
