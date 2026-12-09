import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";

const apiPort = process.env.PDF_SERVER_PORT || "8787";

function collectDistFiles(rootDir: string, current = rootDir): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectDistFiles(rootDir, full));
    } else {
      const rel = `/${path.relative(rootDir, full).replace(/\\/g, "/")}`;
      if (rel !== "/sw.js") {
        results.push(rel);
      }
    }
  }
  return results;
}

function pwaServiceWorkerPlugin(): Plugin {
  return {
    name: "support-pdf-pwa-sw",
    apply: "build",
    closeBundle() {
      const distDir = path.resolve(__dirname, "dist");
      const swPath = path.join(distDir, "sw.js");
      if (!fs.existsSync(swPath)) {
        return;
      }

      const files = ["/", ...collectDistFiles(distDir).sort()];
      const hash = crypto.createHash("sha256");
      for (const rel of files) {
        hash.update(rel);
        if (rel !== "/") {
          const stat = fs.statSync(path.join(distDir, rel.slice(1)));
          hash.update(String(stat.size));
        }
      }
      const version = hash.digest("hex").slice(0, 10);

      let source = fs.readFileSync(swPath, "utf8");
      source = source.replace("__PWA_VERSION__", version);
      source = source.replace(
        /\/\*__PWA_PRECACHE_START__\*\/[\s\S]*?\/\*__PWA_PRECACHE_END__\*\//,
        JSON.stringify(files, null, 2),
      );
      fs.writeFileSync(swPath, source, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [pwaServiceWorkerPlugin()],
  build: {
    chunkSizeWarningLimit: 2200,
  },
  server: {
    proxy: {
      "/api": `http://127.0.0.1:${apiPort}`,
    },
  },
});
