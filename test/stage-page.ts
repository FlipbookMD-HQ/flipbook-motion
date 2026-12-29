import { readFile } from "node:fs/promises";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { build } from "tsup";
import { afterAll, afterEach, beforeAll } from "vitest";
import type { createStage as CreateStage, Stage } from "../src/browser.js";
import type { Format, Scene, SceneNode, TimingMap } from "../src/index.js";
import { tempDir } from "./helpers.js";

declare global {
  interface Window {
    createStage: typeof CreateStage;
    stage: Stage;
  }
}

export const RULES = "default-src 'none'; script-src 'self' 'unsafe-inline'; font-src data:; ";
export const ALLOWED = `${RULES}img-src 'self' blob:; connect-src 'self' blob:`;

/** Opens one browser for a test file, with the browser entry of the package. */
export function useStage() {
  let browser: Browser;
  let code: string;
  const pages: Page[] = [];
  beforeAll(async () => {
    const outDir = await tempDir();
    // The same settings as the package, but in one file, so that a page can use it without a bundler.
    await build({
      config: false,
      silent: true,
      entry: { stage: "src/browser.ts" },
      outDir,
      format: ["esm"],
      platform: "browser",
      target: "es2022",
      noExternal: [/.*/],
      loader: { ".woff2": "dataurl" },
    });
    [code, browser] = await Promise.all([readFile(path.join(outDir, "stage.js"), "utf8"), chromium.launch()]);
  }, 60_000);
  afterAll(() => browser?.close());
  afterEach(async () => {
    await Promise.all(pages.splice(0).map((page) => page.close()));
  });

  /** A page with a stage. `files` can change while it is open. */
  async function open(
    format: Format = "9x16",
    { files = {}, policy = ALLOWED }: { files?: Record<string, Buffer>; policy?: string } = {},
  ) {
    const page = await browser.newPage();
    pages.push(page);
    const requests: string[] = [];
    await page.route("**/*", (route) => {
      const { pathname } = new URL(route.request().url());
      const headers = { "content-security-policy": policy };
      if (pathname === "/") {
        const body = `<canvas></canvas><script type="module">
        import { createStage } from "/stage.js";
        window.createStage = createStage;
      </script>`;
        return route.fulfill({ contentType: "text/html", headers, body });
      }
      if (pathname === "/stage.js") return route.fulfill({ contentType: "text/javascript", body: code });
      requests.push(pathname);
      const body = files[pathname.slice(1)];
      return body ? route.fulfill({ contentType: "application/octet-stream", body }) : route.abort();
    });
    await page.goto("http://stage.test/");
    await page.evaluate(async (format) => {
      window.stage = await window.createStage(document.querySelector("canvas")!, {
        format,
        fileUrl: (src) => src,
      });
    }, format);
    return {
      page,
      requests,
      load: (scene: Scene, timing: TimingMap | null = null) =>
        page.evaluate(([scene, timing]) => window.stage.load(scene, timing), [scene, timing] as const),
      /** The picture at a moment, or right after a change of values, which is not waited for. */
      async pixels(at: number | Scene): Promise<Buffer> {
        const base64 = await page.evaluate(async (at) => {
          const canvas = document.querySelector("canvas")!;
          if (typeof at === "number") window.stage.draw(at);
          else void window.stage.load(at, null);
          const gl = canvas.getContext("webgl2")!;
          const [width, height] = [canvas.width, canvas.height];
          const data = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
          const reader = new FileReader();
          const done = new Promise((resolve) => (reader.onload = resolve));
          reader.readAsDataURL(new Blob([data]));
          await done;
          return (reader.result as string).split(",")[1]!;
        }, at);
        return Buffer.from(base64, "base64");
      },
      pick: (x: number, y: number) => page.evaluate(([x, y]) => window.stage.pick(x, y), [x, y] as const),
      boundsOf: (id: string) => page.evaluate((id) => window.stage.boundsOf(id), id),
      drag: (id: string, to: [number, number], along?: "x" | "y" | "z") =>
        page.evaluate(([id, to, along]) => window.stage.drag(id, to, along), [id, to, along] as const),
    };
  }
  return { open, newPage: () => browser.newPage() };
}

export const hero = (more: Partial<SceneNode> = {}): Partial<SceneNode> => ({
  type: "character",
  space: "3d",
  src: "robot.glb",
  scale: 0.42,
  ...more,
});
export const rect = (more: Partial<SceneNode> = {}): Partial<SceneNode> => ({
  shape: "rect",
  color: "#ff0000",
  size: [0.4, 0.4],
  ...more,
});
