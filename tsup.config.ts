import { defineConfig, type Options } from "tsup";

const shared: Options = { format: ["esm"], dts: true, sourcemap: true };

export default defineConfig([
  {
    ...shared,
    entry: { index: "src/index.ts", cli: "src/cli.ts" },
    platform: "node",
    target: "node22",
  },
  // Building for browsers fails when something here imports a Node module.
  // Three.js and the font are inside. Their source map would be larger than the rest of the package.
  {
    ...shared,
    entry: { browser: "src/browser.ts" },
    platform: "browser",
    target: "es2022",
    noExternal: ["three", /^@fontsource\//],
    loader: { ".woff2": "dataurl" },
    sourcemap: false,
  },
]);
