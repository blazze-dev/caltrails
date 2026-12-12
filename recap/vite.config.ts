// The recap page (Phase 4): built to recap/dist, served by worker/ as Workers static assets.
// Page code and map assets load from the site root (/assets, /map, /fonts); the recap's own data
// loads relative to the page, from its r/<id>/ folder only.
//
//   node apps/caltrails/node_modules/vite/bin/vite.js build apps/caltrails/recap
import { cpSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, "../app/public");

/** Glyphs, sprites and the display face's licence, copied from the app so both draw the same map.
 *  The Roboto 700 subsets themselves sit in recap/public/fonts. */
function appAssets(): Plugin {
  return {
    name: "caltrails-app-assets",
    apply: "build",
    closeBundle() {
      const out = join(HERE, "dist");
      cpSync(join(PUBLIC, "map"), join(out, "map"), { recursive: true });
      mkdirSync(join(out, "fonts"), { recursive: true });
      cpSync(join(PUBLIC, "fonts", "roboto-LICENSE.txt"), join(out, "fonts", "roboto-LICENSE.txt"));
    },
  };
}

export default defineConfig({
  root: HERE,
  base: "/",
  plugins: [appAssets()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 1500,
  },
});
