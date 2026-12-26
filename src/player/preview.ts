import type { Issue } from "../issues.js";
import type { PreviewState } from "../preview.js";
import type { Format } from "../scene.js";
import { SoundClock } from "./clock.js";
import type { createPlayer as CreatePlayer } from "./index.js";

type Player = Awaited<ReturnType<typeof CreatePlayer>>;
const SIZES: Record<Format, [number, number]> = { "9x16": [1080, 1920], "16x9": [1920, 1080] };

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const main = find("main");
const issues = find("#issues");
const play = find<HTMLButtonElement>("#play");
const seek = find<HTMLInputElement>("#seek");
const time = find("#time");

// A variable keeps the player in its own file, instead of a second copy in this one.
const PLAYER_URL = "/player.js";
const { createPlayer } = (await import(PLAYER_URL)) as { createPlayer: typeof CreatePlayer };
const clock = new SoundClock();
let players: { format: Format; player: Player }[] = [];
let fps = 30;
/** The frame on screen, or -1 to draw again. */
let shown = -1;

function report(kind: "problem" | "warning", found: Pick<Issue, "message" | "hint" | "file" | "line">[]) {
  issues.hidden = !found.length;
  issues.dataset.kind = kind;
  issues.role = kind === "problem" ? "alert" : "status";
  issues.replaceChildren(
    ...found.map(({ message, hint, file, line }) => {
      const text = document.createElement("p");
      const place = file ? `${file}${line ? `, line ${line}` : ""}: ` : "";
      text.textContent = `${place}${message} ${hint}`;
      return text;
    }),
  );
}

const label = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
const lastFrame = () => Math.max(0, Math.ceil(clock.duration * fps - 1e-6) - 1);

function showControls() {
  play.textContent = clock.playing ? "Pause" : "Play";
  main.dataset.playing = String(clock.playing);
}

function draw() {
  requestAnimationFrame(draw);
  if (!players.length) return;
  if (clock.playing && clock.time >= clock.duration) {
    clock.pause();
    showControls();
  }
  // Draw the same frames that a video would have.
  const frame = Math.min(lastFrame(), Math.floor(clock.time * fps + 1e-6));
  if (frame === shown) return;
  shown = frame;
  for (const { format, player } of players) {
    if (main.dataset.show === "both" || main.dataset.show === format) player.draw(frame / fps);
  }
  seek.value = String(frame);
  seek.ariaValueText = label(frame / fps);
  time.textContent = `${label(frame / fps)} / ${label(clock.duration)}`;
  main.dataset.frame = String(frame);
}

const get = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The preview could not load a file (${response.status}).`);
  return response;
};
let track: { url: string; buffer: AudioBuffer } | null = null;
let wanted = 0;

/** Shows the newest version. The old picture and sound stay until the new ones are ready. */
async function load(revision: number) {
  wanted = revision;
  const made: { format: Format; player: Player; canvas: HTMLCanvasElement }[] = [];
  const discard = () => made.forEach(({ player }) => player.dispose());
  try {
    const { title, view, errors, warnings } = (await (await get("/api/scene")).json()) as PreviewState;
    if (wanted !== revision) return;
    document.title = `${title || "Preview"} · Flipbook Motion`;
    find("#title").textContent = title || "Flipbook Motion";
    if (view) {
      const { scene, timing, audio, assets } = view;
      let next = track;
      if (audio !== (track?.url ?? null)) {
        next = audio
          ? { url: audio, buffer: await clock.decode(await (await get(audio)).arrayBuffer()) }
          : null;
      }
      for (const format of Object.keys(SIZES) as Format[]) {
        const canvas = document.createElement("canvas");
        const [width, height] = SIZES[format];
        const assetUrl = (src: string) => assets[src] ?? "";
        const player = await createPlayer(canvas, { scene, timing, format, width, height, assetUrl });
        made.push({ format, player, canvas });
      }
      if (wanted !== revision) return discard();
      const old = players;
      players = made;
      track = next;
      fps = scene.fps;
      clock.load(next?.buffer ?? null, scene.duration);
      seek.max = String(lastFrame());
      seek.disabled = play.disabled = false;
      shown = -1;
      for (const { format, canvas } of made) find(`.frame[data-format="${format}"]`).replaceChildren(canvas);
      for (const { player } of old) player.dispose();
    }
    if (errors.length) report("problem", errors);
    else report("warning", warnings);
    main.dataset.revision = String(revision);
  } catch (error) {
    discard();
    if (wanted !== revision) return;
    report("problem", [{ message: (error as Error).message, hint: "Save the file again to retry." }]);
    main.dataset.revision = String(revision);
  }
}

async function toggle() {
  if (play.disabled) return;
  if (clock.playing) {
    clock.pause();
  } else {
    play.disabled = true;
    const started = await clock.play();
    play.disabled = false;
    if (!started) {
      report("warning", [
        { message: "The browser blocked the sound.", hint: "Press Play again to allow it." },
      ]);
    }
  }
  showControls();
}

const jump = (frame: number) => clock.seek(Math.min(lastFrame(), Math.max(0, frame)) / fps);
play.addEventListener("click", () => void toggle());
seek.addEventListener("input", () => jump(Number(seek.value)));
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-choose]")) {
  button.addEventListener("click", () => {
    main.dataset.show = button.dataset.choose;
    for (const other of document.querySelectorAll("[data-choose]")) {
      other.ariaPressed = String(other === button);
    }
    shown = -1;
  });
}
document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || seek.disabled) return;
  const onButton = event.target instanceof HTMLButtonElement;
  if (event.key === " " && !onButton) void toggle();
  else if (event.key === "ArrowLeft") jump(shown - 1);
  else if (event.key === "ArrowRight") jump(shown + 1);
  else return;
  event.preventDefault();
});

if (document.createElement("canvas").getContext("webgl2")) {
  requestAnimationFrame(draw);
  const events = new EventSource("/events");
  const changed = (event: MessageEvent<string>) => {
    if (main.dataset.revision !== event.data) void load(Number(event.data));
  };
  events.addEventListener("reload", changed);
  events.addEventListener("problem", changed);
  events.addEventListener("error", () => {
    // Forget the revision, so that everything loads again if the connection comes back.
    delete main.dataset.revision;
    report("warning", [
      { message: "The preview command has stopped.", hint: "Start it again to see new changes." },
    ]);
  });
} else {
  report("problem", [
    {
      message: "This browser cannot draw the scene, because it has no WebGL 2.",
      hint: "Use a recent browser.",
    },
  ]);
}
