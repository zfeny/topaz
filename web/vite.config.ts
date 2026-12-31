import { defineConfig, type Plugin } from "vite";
import tailwind from "@tailwindcss/vite";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const repoDir = resolve(rootDir, "..");
const topazMode = (process.env.VITE_TOPAZ_MODE ?? "server") as "server" | "demo" | "mobile";
const outDir =
  topazMode === "demo" ? "dist-demo" : topazMode === "mobile" ? "dist-mobile" : "dist";

function copySqlJsWasm(): Plugin {
  return {
    name: "topaz-copy-sqljs-wasm",
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        if (topazMode === "server") return html;
        const preloadLinks = [`    <link rel="preload" href="./sql-wasm-browser.wasm" as="fetch" crossorigin />`];
        if (ctx.bundle) {
          for (const fileName of Object.keys(ctx.bundle)) {
            if (fileName.endsWith(".js") && (fileName.includes("local-engine") || fileName.includes("local-db"))) {
              preloadLinks.push(`    <link rel="modulepreload" crossorigin href="./${fileName}" />`);
            }
          }
        }
        return html.replace("</head>", `${preloadLinks.join("\n")}\n  </head>`);
      },
    },
    closeBundle() {
      if (topazMode === "server") return;
      const src = resolve(repoDir, "node_modules/sql.js/dist/sql-wasm-browser.wasm");
      const targetDir = resolve(rootDir, outDir);
      if (!existsSync(src)) {
        throw new Error(`Missing sql.js WASM binary at ${src}`);
      }
      mkdirSync(targetDir, { recursive: true });
      copyFileSync(src, resolve(targetDir, "sql-wasm-browser.wasm"));
    },
  };
}

export default defineConfig({
  root: rootDir,
  base: topazMode === "server" ? "/" : "./",
  define: {
    __TOPAZ_MODE__: JSON.stringify(topazMode),
  },
  plugins: [tailwind(), copySqlJsWasm()],
  esbuild: { jsx: "automatic" },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" || warning.code === "INVALID_ANNOTATION") return;
        warn(warning);
      },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) return "react";
          if (id.includes("node_modules/lucide-react")) return "icons";
          if (id.includes("node_modules/zod")) return "zod";
          if (topazMode !== "server" && (id.includes("node_modules/sql.js") || id.includes("node_modules/drizzle-orm")))
            return "local-db";
          return undefined;
        },
      },
    },
  },
});
