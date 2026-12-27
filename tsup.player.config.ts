import { defineConfig } from "tsup";

export default defineConfig({
  // The player is one file for the browser, with Three.js and the font inside.
  entry: { player: "src/player/index.ts", preview: "src/player/preview.ts", export: "src/player/export.ts" },
  splitting: false,
  outDir: "player",
  format: ["esm"],
  platform: "browser",
  target: "chrome120",
  noExternal: [/.*/],
  loader: { ".woff2": "dataurl" },
  minify: true,
  clean: true,
});
