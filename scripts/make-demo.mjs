// Makes one web page that plays a project in both formats, until the preview command exists (US-58).
// Run: npm run demo -- examples/proof
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatIssue, loadScene, MotionError } from "../dist/index.js";

const dir = path.resolve(process.argv[2] ?? "examples/proof");
const root = fileURLToPath(new URL("..", import.meta.url));
const dataUrl = (file, type) => `data:${type};base64,${readFileSync(file).toString("base64")}`;
try {
  const { scene, timing } = await loadScene(dir);
  const assets = Object.fromEntries(
    scene.nodes
      .filter((node) => node.src)
      .map(({ src }) => [src, dataUrl(path.join(dir, src), "application/octet-stream")]),
  );
  const track = path.join(dir, "build/track.wav");
  const audio = existsSync(track) ? dataUrl(track, "audio/wav") : "";
  // "<" is escaped so that no text in a scene can end the script.
  const data = JSON.stringify({ scene, timing, assets }).replaceAll("<", "\\u003c");
  const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8" />
<title>Flipbook Motion demo</title>
<style>
  body { margin: 0; padding: 24px; background: #05070f; color: #f3f6ff; font: 16px system-ui; }
  main { display: flex; flex-wrap: wrap; gap: 24px; justify-content: center; align-items: center; }
  canvas { max-width: 100%; border-radius: 8px; }
  #tall { height: 72vh; }
  #wide { height: 46vh; }
  audio { display: block; margin: 24px auto 0; width: min(640px, 100%); }
</style>
<main><canvas id="tall"></canvas><canvas id="wide"></canvas></main>
<audio controls src="${audio}"></audio>
<script type="module">
  import { createPlayer } from "${dataUrl(path.join(root, "player/player.js"), "text/javascript")}";
  const { scene, timing, assets } = ${data};
  const make = (id, format, width, height) =>
    createPlayer(document.getElementById(id), { scene, timing, format, width, height, assetUrl: (src) => assets[src] });
  const players = await Promise.all([make("tall", "9x16", 1080, 1920), make("wide", "16x9", 1920, 1080)]);
  const audio = document.querySelector("audio");
  const draw = () => {
    for (const player of players) player.draw(audio.currentTime);
    requestAnimationFrame(draw);
  };
  draw();
</script>
</html>
`;
  mkdirSync(path.join(root, "demo"), { recursive: true });
  const out = path.join(root, "demo", `${path.basename(dir)}.html`);
  writeFileSync(out, page);
  console.log(`Open ${out}`);
} catch (error) {
  if (!(error instanceof MotionError)) throw error;
  for (const issue of error.issues) console.error(formatIssue(issue));
  process.exitCode = 1;
}
