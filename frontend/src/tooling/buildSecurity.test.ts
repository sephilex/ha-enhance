// @vitest-environment node
import { build } from "vite";
import { describe, expect, it } from "vitest";
import viteConfigExport from "../../vite.config";

const FRONTEND_DIR = decodeURIComponent(
  new URL("../..", import.meta.url).pathname,
).replace(/\/+$/, "");

interface NodeFs {
  existsSync(target: string): boolean;
  mkdtempSync(prefix: string): string;
  readdirSync(dir: string): string[];
  readFileSync(filePath: string, encoding: "utf8"): string;
  rmSync(target: string, options: { recursive: boolean; force: boolean }): void;
}

interface NodeOs {
  tmpdir(): string;
}

interface NodePath {
  join(...paths: string[]): string;
}

function getNodeProcessEnv(): Record<string, string | undefined> {
  return (
    globalThis as unknown as {
      process: { env: Record<string, string | undefined> };
    }
  ).process.env;
}

async function loadNodeModules(): Promise<{ fs: NodeFs; os: NodeOs; path: NodePath }> {
  const [fs, os, path] = await Promise.all([
    import(/* @vite-ignore */ ["node", "fs"].join(":")),
    import(/* @vite-ignore */ ["node", "os"].join(":")),
    import(/* @vite-ignore */ ["node", "path"].join(":")),
  ]);
  return {
    fs: fs as NodeFs,
    os: os as NodeOs,
    path: path as NodePath,
  };
}

describe("production build dev-env stripping & proxy guard", () => {
  it("strips VITE_HA_TOKEN and VITE_HA_URL from production bundles and locks VITE_HA_MODE to demo", async () => {
    const { fs, os, path } = await loadNodeModules();
    const env = getNodeProcessEnv();
    const sentinelToken = "sentinel-dev-token-9f8e7d6c";
    const sentinelUrl = "http://198.51.100.77:8123";

    const prevMode = env.VITE_HA_MODE;
    const prevUrl = env.VITE_HA_URL;
    const prevToken = env.VITE_HA_TOKEN;
    const prevProxy = env.VITE_HA_DEV_PROXY;

    env.VITE_HA_MODE = "live";
    env.VITE_HA_URL = sentinelUrl;
    env.VITE_HA_TOKEN = sentinelToken;
    env.VITE_HA_DEV_PROXY = "true";

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ha-enhance-build-sec-"));
    try {
      const resolved = await viteConfigExport({
        command: "build",
        mode: "production",
        isSsrBuild: false,
        isPreview: false,
      });

      expect(resolved.define?.["import.meta.env.VITE_HA_MODE"]).toBe('"demo"');
      expect(resolved.define?.["import.meta.env.VITE_HA_TOKEN"]).toBe('""');
      expect(resolved.define?.["import.meta.env.VITE_HA_URL"]).toBe('""');

      await build({
        configFile: false,
        root: FRONTEND_DIR,
        envDir: "..",
        logLevel: "silent",
        define: resolved.define,
        plugins: resolved.plugins,
        build: {
          ...resolved.build,
          outDir,
          emptyOutDir: true,
        },
      });

      const filesToScan = fs
        .readdirSync(path.join(outDir, "assets"))
        .filter((name) => name.endsWith(".js") || name.endsWith(".css"))
        .map((name) => path.join(outDir, "assets", name));
      const indexHtmlPath = path.join(outDir, "index.html");
      if (fs.existsSync(indexHtmlPath)) {
        filesToScan.push(indexHtmlPath);
      }
      expect(filesToScan.length).toBeGreaterThan(0);

      for (const filePath of filesToScan) {
        const content = fs.readFileSync(filePath, "utf8");
        expect(content).not.toContain(sentinelToken);
        expect(content).not.toContain("198.51.100.77");
      }
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
      if (prevMode === undefined) delete env.VITE_HA_MODE;
      else env.VITE_HA_MODE = prevMode;
      if (prevUrl === undefined) delete env.VITE_HA_URL;
      else env.VITE_HA_URL = prevUrl;
      if (prevToken === undefined) delete env.VITE_HA_TOKEN;
      else env.VITE_HA_TOKEN = prevToken;
      if (prevProxy === undefined) delete env.VITE_HA_DEV_PROXY;
      else env.VITE_HA_DEV_PROXY = prevProxy;
    }
  }, 60_000);

  it("omits Vite dev server proxy when VITE_HA_DEV_PROXY is explicitly false", async () => {
    const env = getNodeProcessEnv();
    const prevUrl = env.VITE_HA_URL;
    const prevProxy = env.VITE_HA_DEV_PROXY;

    env.VITE_HA_URL = "http://198.51.100.77:8123";
    env.VITE_HA_DEV_PROXY = "false";

    try {
      const resolved = await viteConfigExport({
        command: "serve",
        mode: "development",
        isSsrBuild: false,
        isPreview: false,
      });
      expect(resolved.server?.proxy).toBeUndefined();
    } finally {
      if (prevUrl === undefined) delete env.VITE_HA_URL;
      else env.VITE_HA_URL = prevUrl;
      if (prevProxy === undefined) delete env.VITE_HA_DEV_PROXY;
      else env.VITE_HA_DEV_PROXY = prevProxy;
    }
  });
});
