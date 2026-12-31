import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const VERSION_RE = /^v\d+(?:\.\d+){1,2}$/;

export function readGitTagVersion(): string | null {
  try {
    const tag = execSync("git describe --tags --abbrev=0", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!VERSION_RE.test(tag)) {
      throw new Error("Git tag version must look like v1.5.6, got " + tag);
    }
    return tag;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Git tag version")) throw error;
    return null;
  }
}

export function readStampVersion(): string {
  const stamp = readFileSync("VERSION", "utf8").trim();
  if (!VERSION_RE.test(stamp)) {
    throw new Error("VERSION stamp must look like v1.5.6, got " + stamp);
  }
  return stamp;
}

export function readAppVersion(): string {
  if (existsSync("VERSION")) return readStampVersion();
  const tagged = readGitTagVersion();
  if (tagged) return tagged;
  throw new Error("No git tag or VERSION stamp for the app version");
}

function hashedThemeBoot(): Plugin {
  let hashedHref = "/theme-boot.js";
  return {
    name: "hashed-theme-boot",
    apply: "build",
    buildStart() {
      const source = readFileSync("public/theme-boot.js");
      const hash = createHash("sha256").update(source).digest("hex").slice(0, 8);
      const fileName = "assets/theme-boot-" + hash + ".js";
      hashedHref = "/" + fileName;
      this.emitFile({ type: "asset", fileName, source });
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace('src="/theme-boot.js"', 'src="' + hashedHref + '"');
      },
    },
  };
}

function hashedFontPreloads(): Plugin {
  return {
    name: "hashed-font-preloads",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (!ctx.bundle) return;
        const hrefs = Object.values(ctx.bundle)
          .filter((item) => item.type === "asset" && /monaspace-(neon|xenon)-.+\.woff2$/.test(item.fileName))
          .map((item) => "/" + item.fileName)
          .sort();
        return hrefs.map((href) => ({
          tag: "link",
          attrs: {
            rel: "preload",
            as: "font",
            type: "font/woff2",
            href,
            crossorigin: "anonymous",
          },
          injectTo: "head" as const,
        }));
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), hashedThemeBoot(), hashedFontPreloads()],
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/mcp": "http://127.0.0.1:8787",
      "/files": "http://127.0.0.1:8787",
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/@mantine/")) return "mantine";
        },
      },
    },
  },
});
