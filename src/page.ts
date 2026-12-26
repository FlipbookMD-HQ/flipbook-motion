import type { Format } from "./scene.js";

const STYLE = `
  :root { color-scheme: dark; --bars: 9.5rem; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; background: #05070f; color: #f3f6ff; font: 15px/1.4 system-ui, sans-serif; }
  header, footer { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; padding: .75rem 1rem; }
  h1 { flex: 1; margin: 0; font-size: 1rem; font-weight: 600; overflow-wrap: anywhere; }
  main { flex: 1; display: flex; gap: 1rem; justify-content: center; align-items: center; padding: 0 1rem; }
  /* The largest height at which the shown formats fit side by side. */
  main { --ratio: 2.35; --height: min(100vh - var(--bars), (100vw - 3rem) / var(--ratio)); }
  main[data-show="9x16"] { --ratio: .5625; }
  main[data-show="16x9"] { --ratio: 1.7778; }
  main[data-show="9x16"] [data-format="16x9"], main[data-show="16x9"] [data-format="9x16"] { display: none; }
  .frame { height: calc(var(--height)); background: #0b1020; border-radius: 6px; overflow: hidden; }
  .frame[data-format="9x16"] { aspect-ratio: 9 / 16; }
  .frame[data-format="16x9"] { aspect-ratio: 16 / 9; }
  canvas { display: block; width: 100%; height: 100%; }
  button { min-width: 4rem; padding: .45rem .9rem; border: 1px solid #3a4666; border-radius: 6px; background: #141b30; color: inherit; font: inherit; cursor: pointer; }
  button[aria-pressed="true"], #play { background: #7c9cff; border-color: #7c9cff; color: #05070f; font-weight: 600; }
  button:focus-visible, input:focus-visible { outline: 2px solid #ffd166; outline-offset: 2px; }
  button:disabled { opacity: .5; cursor: default; }
  #seek { flex: 1; min-width: 10rem; accent-color: #7c9cff; }
  #time { font-variant-numeric: tabular-nums; }
  #issues { margin: 0 1rem .5rem; padding: .6rem .9rem; border-radius: 6px; max-height: 30vh; overflow: auto; }
  #issues[data-kind="problem"] { background: #4a1626; }
  #issues[data-kind="warning"] { background: #3b3213; }
  #issues p { margin: .2rem 0; overflow-wrap: anywhere; }
`;

/** The preview page. Text from the project is added by the script, never as HTML. */
export function previewPage(nonce: string, format?: Format): string {
  const show = format ?? "both";
  const choice = (value: string, label: string) =>
    `<button type="button" data-choose="${value}" aria-pressed="${value === show}">${label}</button>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Flipbook Motion</title>
<link rel="icon" href="data:,">
<style nonce="${nonce}">${STYLE}</style>
<script type="module" src="/preview.js"></script>
</head>
<body>
<header>
  <h1 id="title">Flipbook Motion</h1>
  <div role="group" aria-label="Format">
    ${choice("both", "Both")} ${choice("9x16", "9:16")} ${choice("16x9", "16:9")}
  </div>
</header>
<div id="issues" role="status" hidden></div>
<main data-show="${show}">
  <div class="frame" data-format="9x16"></div>
  <div class="frame" data-format="16x9"></div>
</main>
<footer>
  <button id="play" type="button" disabled>Play</button>
  <input id="seek" type="range" min="0" max="0" value="0" step="1" aria-label="Frame" disabled>
  <output id="time">0:00.00</output>
</footer>
</body>
</html>
`;
}
