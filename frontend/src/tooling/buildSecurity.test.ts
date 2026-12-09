// @vitest-environment node
import { build } from "vite";
import { describe, expect, it } from "vitest";
import viteConfigExport from "../../vite.config";

const FRONTEND_DIR = decodeURIComponent(
  new URL("../..", import.meta.url).pathname,
).replace(/\/+$/, "");

interface NodeFs {
  existsSync(target: string): boolean;
  mkdirSync(target: string, options?: { recursive?: boolean }): void;
  mkdtempSync(prefix: string): string;
  readdirSync(dir: string): string[];
  readFileSync(filePath: string, encoding: "utf8"): string;
  rmSync(target: string, options: { recursive: boolean; force: boolean }): void;
  statSync(target: string): { isDirectory(): boolean };
  writeFileSync(filePath: string, data: string, encoding?: "utf8"): void;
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

  it("builds mode 'ha' with /ha-enhance/ base, oauth mode, PWA manifest/icons, no SW, no demo/, no dotfiles/maps, and preserves panel-launcher.js", async () => {
    const { fs, os, path } = await loadNodeModules();
    const env = getNodeProcessEnv();
    const sentinelToken = "sentinel-ha-token-1a2b3c4d";
    const sentinelUrl = "http://198.51.100.88:8123";

    const prevMode = env.VITE_HA_MODE;
    const prevUrl = env.VITE_HA_URL;
    const prevToken = env.VITE_HA_TOKEN;
    const prevProxy = env.VITE_HA_DEV_PROXY;

    env.VITE_HA_MODE = "live";
    env.VITE_HA_URL = sentinelUrl;
    env.VITE_HA_TOKEN = sentinelToken;
    env.VITE_HA_DEV_PROXY = "true";

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "ha-enhance-build-ha-"));
    try {
      // Seed panel-launcher.js + stale artifacts to verify selective cleanup
      fs.writeFileSync(
        path.join(outDir, "panel-launcher.js"),
        'customElements.define("ha-enhance-panel-launcher", class {});\n',
        "utf8",
      );
      fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });
      fs.writeFileSync(path.join(outDir, "assets", "stale-old.js"), "stale", "utf8");

      const resolved = await viteConfigExport({
        command: "build",
        mode: "ha",
        isSsrBuild: false,
        isPreview: false,
      });

      expect(resolved.base).toBe("/ha-enhance/");
      expect(resolved.define?.["import.meta.env.VITE_HA_MODE"]).toBe('"oauth"');
      expect(resolved.define?.["import.meta.env.VITE_HA_TOKEN"]).toBe('""');
      expect(resolved.define?.["import.meta.env.VITE_HA_URL"]).toBe('""');
      expect(resolved.build?.target).toBe("safari15");
      expect(resolved.build?.cssTarget).toBe("safari15");

      await build({
        configFile: false,
        root: FRONTEND_DIR,
        envDir: "..",
        base: resolved.base,
        logLevel: "silent",
        define: resolved.define,
        plugins: resolved.plugins,
        build: {
          ...resolved.build,
          outDir,
          emptyOutDir: false,
        },
      });

      // panel-launcher.js preserved; stale bundle cleaned
      expect(fs.existsSync(path.join(outDir, "panel-launcher.js"))).toBe(true);
      expect(fs.existsSync(path.join(outDir, "assets", "stale-old.js"))).toBe(false);

      // demo/ excluded from HA integration bundle
      expect(fs.existsSync(path.join(outDir, "demo"))).toBe(false);

      // index.html checks
      const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
      expect(indexHtml).toContain("HA Enhance");
      expect(indexHtml).toContain('/ha-enhance/manifest.webmanifest');
      expect(indexHtml).toContain('/ha-enhance/icons/apple-touch-icon.png');
      expect(indexHtml).toContain('name="apple-mobile-web-app-capable"');
      expect(indexHtml).toContain('name="apple-mobile-web-app-status-bar-style"');

      // manifest.webmanifest checks
      const manifestRaw = fs.readFileSync(path.join(outDir, "manifest.webmanifest"), "utf8");
      const manifest = JSON.parse(manifestRaw) as {
        start_url: string;
        scope: string;
        display: string;
        icons: Array<{ src: string }>;
      };
      expect(manifest.start_url).toBe("/ha-enhance/");
      expect(manifest.scope).toBe("/ha-enhance/");
      expect(manifest.display).toBe("standalone");
      expect(manifest.icons.length).toBeGreaterThanOrEqual(2);

      // Required icons present
      for (const iconRel of [
        "icons/apple-touch-icon.png",
        "icons/icon-192.png",
        "icons/icon-512.png",
        "icons/icon.svg",
      ]) {
        expect(fs.existsSync(path.join(outDir, iconRel))).toBe(true);
      }

      // Walk output recursively: no .map, no dotfiles, no secret leaks, no Service Worker registration
      const walk = (dir: string): string[] => {
        const results: string[] = [];
        for (const entry of fs.readdirSync(dir)) {
          expect(entry.startsWith(".")).toBe(false);
          expect(entry.endsWith(".map")).toBe(false);
          const full = path.join(dir, entry);
          if (fs.statSync(full).isDirectory()) {
            results.push(...walk(full));
          } else {
            results.push(full);
          }
        }
        return results;
      };

      const allFiles = walk(outDir);
      const textFiles = allFiles.filter(
        (file) =>
          file.endsWith(".js") ||
          file.endsWith(".css") ||
          file.endsWith(".html") ||
          file.endsWith(".webmanifest"),
      );
      expect(textFiles.length).toBeGreaterThan(0);

      for (const filePath of textFiles) {
        const content = fs.readFileSync(filePath, "utf8");
        expect(content).not.toContain(sentinelToken);
        expect(content).not.toContain("198.51.100.88");
        expect(content).not.toContain("serviceWorker.register");
        expect(content).not.toContain("navigator.serviceWorker");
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
});
