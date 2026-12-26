import { defineConfig } from "tsup";

export default defineConfig({
  // One file for the browser, with Three.js and the font inside. Pages never load anything else.
  entry: { player: "src/player/index.ts" },
  outDir: "player",
  format: ["esm"],
  platform: "browser",
  target: "chrome120",
  noExternal: [/.*/],
  loader: { ".woff2": "dataurl" },
  minify: true,
  clean: true,
});
