import { readFile } from "node:fs/promises";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll } from "vitest";
import type { Format, Scene, SceneNode } from "../src/index.js";
import type { createPlayer } from "../src/player/index.js";
import type { TimingMap } from "../src/timing.js";
import { robot } from "./helpers.js";

type Player = Awaited<ReturnType<typeof createPlayer>>;
declare global {
  interface Window {
    createPlayer: typeof createPlayer;
    player: Player;
  }
}

const PAGE = `<canvas></canvas><script type="module">
import { createPlayer } from "/player.js";
window.createPlayer = createPlayer;
</script>`;

export interface Frame {
  width: number;
  height: number;
  data: Buffer;
  /** The color at a position in the scene, from -1 to 1. */
  at(x: number, y: number): number[];
}

/** Opens one browser for a test file. Its pages cannot reach the network. */
export function useBrowser() {
  let browser: Browser;
  let code: string;
  const requests: string[] = [];
  beforeAll(async () => {
    code = await readFile("player/player.js", "utf8");
    browser = await chromium.launch();
  }, 60_000);
  afterAll(() => browser?.close());

  async function open(
    scene: Scene,
    timing: TimingMap | null = null,
    {
      format = "9x16",
      width = 180,
      height = 320,
      images = {},
    }: { format?: Format; width?: number; height?: number; images?: Record<string, Buffer> } = {},
  ) {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      requests.push(url.pathname);
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: PAGE });
      if (url.pathname === "/player.js") return route.fulfill({ contentType: "text/javascript", body: code });
      const image = images[url.pathname.slice(1)];
      return image ? route.fulfill({ contentType: "image/png", body: image }) : route.abort();
    });
    await page.goto("http://motion.test/");
    await page.evaluate(
      async (options) => {
        window.player = await window.createPlayer(document.querySelector("canvas")!, options);
      },
      { scene, timing, format, width, height },
    );
    return {
      page,
      async draw(time: number): Promise<Frame> {
        const base64 = await page.evaluate((time) => {
          const canvas = document.querySelector("canvas")!;
          window.player.draw(time);
          const copy = document.createElement("canvas");
          [copy.width, copy.height] = [canvas.width, canvas.height];
          const context = copy.getContext("2d")!;
          context.drawImage(canvas, 0, 0);
          const { data } = context.getImageData(0, 0, copy.width, copy.height);
          let text = "";
          for (let i = 0; i < data.length; i += 8192)
            text += String.fromCharCode(...data.subarray(i, i + 8192));
          return btoa(text);
        }, time);
        const data = Buffer.from(base64, "base64");
        return {
          width,
          height,
          data,
          at(x, y) {
            const column = Math.min(width - 1, Math.floor(((x + 1) / 2) * width));
            const row = Math.min(height - 1, Math.floor(((1 - y) / 2) * height));
            return [...data.subarray((row * width + column) * 4, (row * width + column) * 4 + 3)];
          },
        };
      },
    };
  }
  return { open, requests };
}

/** The box around every pixel that `matches`, in pixels, and how many there are. */
export function find({ data, width }: Frame, matches: (r: number, g: number, b: number) => boolean) {
  const box = { left: Infinity, right: -1, top: Infinity, bottom: -1, count: 0 };
  for (let i = 0; i < data.length; i += 4) {
    if (!matches(data[i]!, data[i + 1]!, data[i + 2]!)) continue;
    const [x, y] = [(i / 4) % width, Math.floor(i / 4 / width)];
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
    box.count++;
  }
  return { ...box, width: box.right - box.left + 1, height: box.bottom - box.top + 1 };
}

/** A short scene without a track. The nodes are called n0, n1 and so on. */
export const scene = (nodes: Partial<SceneNode>[], more: Partial<Scene> = {}): Scene => ({
  version: 1,
  duration: 2,
  fps: 30,
  background: "#102030",
  nodes: nodes.map((node, i) => ({ id: `n${i}`, type: "shape", space: "2d", ...node }) as SceneNode),
  animations: [],
  framing: {},
  ...more,
});

export const isRed = (r: number, g: number, b: number) => r > 200 && g < 60 && b < 60;
export const isLight = (r: number, g: number, b: number) => r > 180 && g > 180 && b > 180;
/** The files that the starter needs. */
export const assets = async () => ({ "assets/robot.glb": await robot() });
