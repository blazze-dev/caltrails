import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const MARIN = fileURLToPath(new URL("./pipeline/out/marin/", import.meta.url));

// `npm run dev` only: loads app/src/dev/phone.ts before main.ts, the stand-in for the phone's
// Recorder plugin that ?phone turns on. Builds never include it.
const devPhone: Plugin = {
  name: "dev-phone",
  apply: "serve",
  // The page reads its maps from ./packs/ when no ?packs= is given; in dev that is the Marin
  // pack the pipeline already built, so Explore and Map show maps without a URL parameter.
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url?.startsWith("/packs/")) req.url = `/@fs${MARIN}${req.url.slice("/packs/".length)}`;
      next();
    });
  },
  transformIndexHtml: () => [{ tag: "script", attrs: { type: "module", src: "/src/dev/phone.ts" }, injectTo: "head" }],
};

// The web layer lives in app/ and builds to app/dist, which Capacitor copies into android/.
export default defineConfig({
  plugins: [devPhone],
  root: "app",
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
