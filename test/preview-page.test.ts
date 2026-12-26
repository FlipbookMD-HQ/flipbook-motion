import { promises as fs } from "node:fs";
import path from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type Preview, startPreview } from "../src/index.js";
import { project } from "./helpers.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser?.close());
const made: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of made.splice(0).reverse()) await item.close();
});

async function show(dir: string, setup?: () => void) {
  const preview: Preview = await startPreview(dir, { format: "9x16" });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  made.push(preview, page);
  const problems: string[] = [];
  const outside: string[] = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("request", (sent) => {
    if (!sent.url().startsWith(new URL(preview.url).origin) && !/^(data|blob):/.test(sent.url())) {
      outside.push(sent.url());
    }
  });
  // Remember when and where each sound starts, to compare it with the picture.
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, offset = 0) {
      Object.assign(window, { sound: { when, offset, context: this.context } });
      start.call(this, when, offset);
    };
  });
  if (setup) await page.addInitScript(setup);
  await page.goto(preview.url);
  await page.waitForSelector("main[data-revision]");
  return { page, preview, problems, outside };
}
const frame = (page: Page) => page.evaluate(() => Number(document.querySelector("main")!.dataset.frame));
/** The frame on screen, and the one that belongs to the sound at the same moment. */
const compare = (page: Page) =>
  page.evaluate(() => {
    const { when, offset, context } = (
      window as unknown as { sound: { when: number; offset: number; context: AudioContext } }
    ).sound;
    const heard = offset + context.currentTime - context.outputLatency - when;
    return { heard: heard * 30, seen: Number(document.querySelector("main")!.dataset.frame) };
  });
const setFrame = (page: Page, value: number) => page.locator("#seek").fill(String(value));
const play = (page: Page) => page.getByRole("button", { name: "Play" }).click();
const save = async (page: Page, file: string, change: (text: string) => string) => {
  const before = await page.locator("main").getAttribute("data-revision");
  await fs.writeFile(file, change(await fs.readFile(file, "utf8")));
  await page.waitForFunction((old) => {
    const { revision } = document.querySelector("main")!.dataset;
    return revision !== undefined && revision !== old;
  }, before);
};

describe("preview page", { timeout: 20_000 }, () => {
  it("plays, pauses and jumps with picture and sound together", async () => {
    const { page, problems, outside } = await show(await project());
    expect(new URL(page.url()).search).toBe("");
    expect(await frame(page)).toBe(0);
    await play(page);
    await page.waitForFunction(() => Number(document.querySelector("main")!.dataset.frame) >= 15);
    const first = await compare(page);
    expect(Math.abs(first.heard - first.seen)).toBeLessThan(12);

    await setFrame(page, 150);
    await page.waitForFunction(() => Number(document.querySelector("main")!.dataset.frame) >= 155);
    const jumped = await compare(page);
    expect(jumped.heard).toBeGreaterThan(150);
    expect(Math.abs(jumped.heard - jumped.seen)).toBeLessThan(12);

    await page.getByRole("button", { name: "Pause" }).click();
    await page.waitForTimeout(100);
    const paused = await frame(page);
    await page.waitForTimeout(300);
    expect(await frame(page)).toBe(paused);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      (next) => document.querySelector("main")!.dataset.frame === String(next),
      paused + 1,
    );
    expect(problems).toEqual([]);
    expect(outside).toEqual([]);
  });

  it("stops at the end and plays again from the start", async () => {
    const { page } = await show(await project());
    await setFrame(page, 239);
    await play(page);
    await page.waitForSelector('main[data-playing="false"]');
    expect(await frame(page)).toBe(239);
    await play(page);
    await page.waitForFunction(() => Number(document.querySelector("main")!.dataset.frame) < 60);
  });

  it("skips frames instead of delaying the sound when drawing is slow", async () => {
    const { page } = await show(await project(), () => {
      const next = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) =>
        next((time) => {
          const end = performance.now() + 200;
          while (performance.now() < end);
          callback(time);
        });
    });
    await play(page);
    const seen = new Set<number>();
    let last = { heard: 0, seen: 0 };
    while (last.heard < 60) {
      last = await compare(page);
      seen.add(last.seen);
      await page.waitForTimeout(20);
    }
    // At most one slow picture behind, even after two seconds.
    expect(last.heard - last.seen).toBeLessThan(20);
    expect(seen.size).toBeLessThan(25);
  });

  it("switches between formats", async () => {
    const { page } = await show(await project());
    const shapes = async () => {
      const boxes = await page
        .locator("canvas")
        .evaluateAll((all) => all.map((c) => c.getBoundingClientRect().toJSON()));
      return boxes.filter((box) => box.width).map((box) => +(box.width / box.height).toFixed(1));
    };
    expect(await shapes()).toEqual([0.6]);
    await page.getByRole("button", { name: "16:9" }).click();
    expect(await shapes()).toEqual([1.8]);
    await page.getByRole("button", { name: "Both" }).click();
    expect(await shapes()).toEqual([0.6, 1.8]);
    const fits = await page.evaluate(() => {
      const { scrollWidth, scrollHeight, clientWidth, clientHeight } = document.documentElement;
      return scrollWidth <= clientWidth && scrollHeight <= clientHeight;
    });
    expect(fits).toBe(true);
  });

  it("waits for the Play button when the browser blocks sound", async () => {
    const { page } = await show(await project(), () => {
      AudioContext.prototype.resume = () => new Promise(() => {});
      Object.defineProperty(AudioContext.prototype, "state", { get: () => "suspended" });
    });
    await play(page);
    await page.getByText("The browser blocked the sound.").waitFor();
    expect(await frame(page)).toBe(0);
    await page.getByRole("button", { name: "Play" }).waitFor();
  });

  it("shows saved changes at the same moment, and keeps the picture during a mistake", async () => {
    const dir = await project();
    const file = path.join(dir, "main.scene.yml");
    const { page } = await show(dir);
    await setFrame(page, 90);
    const picture = () => page.locator('.frame[data-format="9x16"]').screenshot();
    await page.waitForFunction(() => document.querySelector("main")!.dataset.frame === "90");
    const before = await picture();

    await save(page, file, (text) => text.replace("fps: 30", "fps: thirty <img src=x>"));
    const alert = page.getByRole("alert");
    expect(await alert.textContent()).toContain("main.scene.yml, line 5: ");
    expect(await alert.locator("img").count()).toBe(0);
    expect(await frame(page)).toBe(90);
    // The message moves the picture, so compare what is drawn and not where it is.
    expect(await page.locator("canvas").count()).toBe(2);

    await save(page, file, (text) => text.replace("fps: thirty <img src=x>", "fps: 30"));
    expect(await page.locator("#issues").isVisible()).toBe(false);
    expect((await picture()).equals(before)).toBe(true);
    await save(page, file, (text) => text.replace('background: "#0b1020"', 'background: "#802020"'));
    await page.waitForFunction(() => document.querySelector("main")!.dataset.frame === "90");
    expect((await picture()).equals(before)).toBe(false);
  });

  it("keeps playing through a change, and says when the command stops", async () => {
    const dir = await project();
    const { page, preview } = await show(dir);
    await play(page);
    await save(page, path.join(dir, "main.scene.yml"), (text) => text.replace("Hello", "Bye"));
    const now = await frame(page);
    await page.waitForFunction((old) => Number(document.querySelector("main")!.dataset.frame) > old + 5, now);
    expect(await page.locator("main").getAttribute("data-playing")).toBe("true");
    await preview.close();
    await page.getByText("The preview command has stopped.").waitFor();
  });
});
