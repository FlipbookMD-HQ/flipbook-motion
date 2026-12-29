// Installs the packed package in an empty folder and uses it, as a new user would.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
// The Chromium on this computer belongs to the locked version of Playwright.
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const playwright = lock.packages["node_modules/playwright"].version;
const dir = mkdtempSync(path.join(tmpdir(), "motion-package-"));
const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
try {
  run("npm", ["pack", "--pack-destination", dir], root);
  writeFileSync(path.join(dir, "package.json"), '{"private":true}\n');
  run(
    "npm",
    ["install", "--no-audit", "--no-fund", `./flipbook-md-motion-${version}.tgz`, `playwright@${playwright}`],
    dir,
  );
  for (const file of ["LICENSE", "THIRD-PARTY.md", "starter/ASSETS.md"]) {
    readFileSync(path.join(dir, "node_modules/@flipbook-md/motion", file));
  }
  writeFileSync(
    path.join(dir, "use.mjs"),
    `import { readFile } from "node:fs/promises";
import { startPreview, version } from "@flipbook-md/motion";
import { main } from "@flipbook-md/motion/cli";
if (version !== ${JSON.stringify(version)}) throw new Error("Wrong version: " + version);
const player = await readFile("node_modules/@flipbook-md/motion/player/player.js", "utf8");
if (!player.includes("createPlayer")) throw new Error("The player is missing");
if (await main(["new", "my video"])) throw new Error("new failed");
await readFile("my video/assets/robot.glb");
if (await main(["check", "my video"])) throw new Error("check failed");
const { url, close } = await startPreview("my video");
const page = await fetch(url, { redirect: "manual" });
if (page.status !== 303) throw new Error("preview failed");
const headers = { cookie: page.headers.get("set-cookie").split(";")[0] };
const script = await fetch(new URL("/preview.js", url), { headers });
if (!script.ok || !(await script.text()).includes("/player.js")) throw new Error("The preview page is missing");
await close();
if (await main(["export", "my video", "--format", "9x16", "--fps", "1"])) throw new Error("export failed");
await readFile("my video/build/main-9x16.mp4");
`,
  );
  console.log(run(process.execPath, ["use.mjs"], dir));
  // The browser entry in a real page, with nothing but the installed files.
  writeFileSync(
    path.join(dir, "page.mjs"),
    `import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
const root = "http://package.test/";
const imports = {
  "@flipbook-md/motion/browser": "/node_modules/@flipbook-md/motion/dist/browser.js",
  yaml: "/node_modules/yaml/browser/index.js",
};
const html = '<script type="importmap">' + JSON.stringify({ imports }) + "</script>";
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.route(root + "**", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    await route.fulfill({ contentType: "text/javascript", body: await readFile("." + pathname) });
  });
  await page.goto(root);
  const text = (await readFile("my video/main.scene.yml", "utf8")).replace("part: lead", "part: leed");
  const { issues } = await page.evaluate(async (text) => {
    const { filesOf, parseScene } = await import("@flipbook-md/motion/browser");
    const files = filesOf(text).map((use) => ({ ...use, clips: ["Idle", "Wave", "Jump"], problem: null }));
    const track = { duration: 15, notes: ["lead"], energy: ["lead"] };
    return parseScene(text, { file: "main.scene.yml", files, track });
  }, text);
  if (issues.length !== 1 || issues[0].hint !== 'Did you mean "lead"?' || !issues[0].line)
    throw new Error("The browser entry gives other answers: " + JSON.stringify(issues));
  const picked = await page.evaluate(async () => {
    const { createStage } = await import("@flipbook-md/motion/browser");
    const stage = await createStage(document.createElement("canvas"), { format: "16x9", fileUrl: String });
    const node = { id: "square", type: "shape", space: "2d", shape: "rect" };
    const scene = { version: 1, duration: 1, fps: 30, background: "#000000", nodes: [node], animations: [], framing: {} };
    await stage.load(scene, null);
    return stage.pick(0.5, 0.5);
  });
  if (picked[0] !== "square") throw new Error("The stage does not draw");
} finally {
  await browser.close();
}
`,
  );
  run(process.execPath, ["page.mjs"], dir);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
