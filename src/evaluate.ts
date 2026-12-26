import type { Animation, Ease, Format, Scene, SceneNode, Value } from "./scene.js";
import type { TimingMap } from "./timing.js";

/** Everything that can change in one node, for one moment. Its other fields are in the scene. */
export interface NodeState {
  id: string;
  position: number[];
  /** Degrees around x, y and z. */
  rotation: number[];
  scale: number;
  opacity: number;
  visible: boolean;
  color?: string;
  intensity?: number;
  /** The clip a character plays. It may have finished already. */
  clip?: ClipState;
  /** The clip that `clip` interrupted, so that one can blend into the other. */
  clipBefore?: ClipState;
  /** The clip a character repeats while no other plays. */
  idle?: ClipState;
}

export interface ClipState {
  name: string;
  /** Seconds since it began. */
  time: number;
}

export interface SceneState {
  background: string;
  camera: { position: number[]; lookAt: number[]; fov: number };
  /** In the order of the scene. */
  nodes: NodeState[];
}

type Camera = SceneState["camera"];

/** Shows a character of about two meters, in the widescreen format. */
const CAMERA: Camera = { position: [0, 1.4, 5], lookAt: [0, 1, 0], fov: 40 };

/**
 * The camera of a format. Without its own, it uses the other format's, or a default.
 *
 * `fov` is measured from top to bottom, so a vertical camera shows even more in widescreen. The other
 * way around it would cut off the sides, so the view widens until the middle square is still seen.
 */
function cameraFor({ framing }: Scene, format: Format): Camera {
  const own = framing[format]?.camera;
  if (own) return own;
  if (format === "16x9") return framing["9x16"]?.camera ?? CAMERA;
  const wide = framing["16x9"]?.camera ?? CAMERA;
  const half = Math.atan((Math.tan((wide.fov * Math.PI) / 360) * 16) / 9);
  return { ...wide, fov: (half * 360) / Math.PI };
}

/** Two times closer than this are the same moment. */
const SAME = 1e-9;

const EASES: Record<Ease, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x ** 3,
  out: (x) => 1 - (1 - x) ** 3,
  "in-out": (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2),
};

function blend(from: Value, to: Value, amount: number): Value {
  const mix = (a: number, b: number) => a + (b - a) * amount;
  if (typeof from === "number" && typeof to === "number") return mix(from, to);
  if (Array.isArray(from) && Array.isArray(to)) return from.map((value, i) => mix(value, to[i]!));
  const channel = (color: Value, i: number) => parseInt(String(color).slice(1 + i * 2, 3 + i * 2), 16);
  const hex = [0, 1, 2].map((i) => Math.round(mix(channel(from, i), channel(to, i))));
  return `#${hex.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/** The index of the last item at or before `time`, or -1. `times` must be sorted. */
function lastBefore(times: readonly number[], time: number): number {
  let [low, high] = [0, times.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! <= time + SAME) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The times when an animation starts, or null when there is no track. */
function eventTimes(animation: Animation, timing: TimingMap | null, fps: number): number[] | null {
  if (!timing || (animation.source !== "beat" && animation.source !== "note")) return null;
  const events =
    animation.source === "beat"
      ? timing.beats.filter(
          ({ index }) => index >= animation.offset && (index - animation.offset) % animation.every === 0,
        )
      : timing.notes.filter(({ part }) => animation.part === undefined || part === animation.part);
  // Start on the nearest frame. An event that is shorter than a frame then still appears on one.
  return events.map(({ time }) => Math.round(time * fps) / fps);
}

type ValueAt = (time: number) => Value | undefined;

function animated(animation: Animation, timing: TimingMap | null, fps: number): ValueAt {
  if (animation.source === "keys") {
    const { keys } = animation;
    const times = keys.map((key) => key.time);
    return (time) => {
      const i = lastBefore(times, time);
      const [last, next] = [keys[i], keys[i + 1]];
      if (!last) return keys[0]!.value;
      if (!next) return last.value;
      const amount = (time - last.time) / (next.time - last.time);
      return blend(last.value, next.value, EASES[next.ease](Math.max(0, amount)));
    };
  }
  if ("clip" in animation || !timing) return () => undefined;
  const { from, to } = animation;
  if (animation.source === "energy") {
    const { rate, mix, parts } = timing.energy;
    const levels = animation.part === "mix" ? mix : (parts[animation.part] ?? []);
    return (time) => {
      // Each level describes a short stretch of sound, so it belongs to the middle of it.
      const at = Math.min(Math.max(time * rate - 0.5, 0), Math.max(levels.length - 1, 0));
      const [before, after] = [levels[Math.floor(at)] ?? 0, levels[Math.ceil(at)] ?? 0];
      return blend(from, to, before + (after - before) * (at % 1));
    };
  }
  const { length, ease } = animation;
  const times = eventTimes(animation, timing, fps) ?? [];
  return (time) => {
    const start = times[lastBefore(times, time)];
    if (start === undefined) return to;
    return blend(from, to, EASES[ease](Math.min(1, Math.max(0, (time - start) / length))));
  };
}

function clips(animations: Animation[], timing: TimingMap | null, fps: number) {
  const events = animations.flatMap((animation) =>
    "clip" in animation
      ? (eventTimes(animation, timing, fps) ?? []).map((start) => ({ name: animation.clip, start }))
      : [],
  );
  // At the same moment, the animation that comes last in the scene wins.
  const starts = new Map(events.map((event) => [event.start, event]));
  const sorted = [...starts.values()].sort((a, b) => a.start - b.start);
  const times = sorted.map(({ start }) => start);
  return (time: number): Pick<NodeState, "clip" | "clipBefore"> => {
    const last = lastBefore(times, time);
    const at = (index: number) => {
      const event = sorted[index];
      return event && { name: event.name, time: Math.max(0, time - event.start) };
    };
    const [clip, clipBefore] = [at(last), at(last - 1)];
    return { ...(clip ? { clip } : {}), ...(clipBefore ? { clipBefore } : {}) };
  };
}

function prepareNode(node: SceneNode, scene: Scene, timing: TimingMap | null) {
  const own = scene.animations.filter((animation) => animation.node === node.id);
  const values = new Map(
    own.flatMap((a) => (a.property ? [[a.property, animated(a, timing, scene.fps)] as const] : [])),
  );
  // A directional light shines from its position to the origin, so it cannot start there.
  const start = node.space === "2d" ? [0, 0] : node.kind === "directional" ? [2, 4, 3] : [0, 0, 0];
  const clipAt = clips(own, timing, scene.fps);
  return (time: number, format: Format): NodeState => {
    const layout = scene.framing[format]?.nodes[node.id];
    const value = <T extends Value>(property: string, still: T) =>
      (values.get(property)?.(time) ?? still) as T;
    const state: NodeState = {
      id: node.id,
      position: value("position", layout?.position ?? node.position ?? start),
      rotation: value("rotation", node.rotation ?? [0, 0, 0]),
      // The layout's scale multiplies, so a pulse keeps its strength in both formats.
      scale: value("scale", node.scale ?? 1) * (layout?.scale ?? 1),
      opacity: value("opacity", node.opacity ?? 1),
      visible: layout?.visible ?? node.visible ?? true,
    };
    if (["shape", "text", "light"].includes(node.type)) state.color = value("color", node.color ?? "#ffffff");
    if (node.type === "light") state.intensity = value("intensity", node.intensity ?? 1);
    if (node.idle) state.idle = { name: node.idle, time };
    return Object.assign(state, clipAt(time));
  };
}

/** Sorts out the events once, for a scene that will be drawn many times. */
export function prepare(scene: Scene, timing: TimingMap | null) {
  const nodes = scene.nodes.map((node) => prepareNode(node, scene, timing));
  return (time: number, format: Format): SceneState => {
    return {
      background: scene.background,
      camera: cameraFor(scene, format),
      nodes: nodes.map((stateAt) => stateAt(time, format)),
    };
  };
}

/** Works out every value of a scene for one moment. It depends on nothing else, such as earlier frames. */
export function evaluate(scene: Scene, timing: TimingMap | null, time: number, format: Format): SceneState {
  return prepare(scene, timing)(time, format);
}
