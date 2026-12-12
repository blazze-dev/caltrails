// Builds the You tab harness for the headless gate: OUT=<dir> vite build --config <this file>.
import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export default defineConfig({
  root: here,
  base: "./",
  publicDir: fileURLToPath(new URL("../../../../public", import.meta.url)),
  logLevel: "warn",
  build: { outDir: process.env.OUT, emptyOutDir: true },
});
