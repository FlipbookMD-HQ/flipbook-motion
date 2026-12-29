import { promises as fs } from "node:fs";
import path from "node:path";
import { readCharacter } from "./character.js";
import {
  type FieldPath,
  FieldReader,
  type Fields,
  formatPath,
  isColor,
  isVector,
  quote,
  suggest,
} from "./fields.js";
import { readYaml, relativeTo, resolveInside } from "./files.js";
import { type Issue, MotionError } from "./issues.js";
import { locate, type Project } from "./project.js";
import { readTiming, type TimingMap } from "./timing.js";

export const FORMATS = ["9x16", "16x9"] as const;
export type Format = (typeof FORMATS)[number];
const NODE_TYPES = ["shape", "text", "image", "character", "light", "group"] as const;
export type NodeType = (typeof NODE_TYPES)[number];
const EASES = ["linear", "in", "out", "in-out"] as const;
export type Ease = (typeof EASES)[number];
const EVENTS = ["beat", "note", "energy"] as const;
const SHAPES = { "2d": ["rect", "circle"], "3d": ["box", "sphere", "plane"] } as const;

/** `2d` positions run from -1 to 1 within the frame; `3d` positions are in meters. */
export type Space = "2d" | "3d";
export type Value = number | number[] | string;

export interface SceneNode {
  id: string;
  type: NodeType;
  space: Space;
  parent?: string;
  position?: number[];
  rotation?: number[];
  scale?: number;
  opacity?: number;
  visible?: boolean;
  shape?: string;
  size?: number[];
  color?: string;
  text?: string;
  textSize?: number;
  align?: "left" | "center" | "right";
  src?: string;
  /** The clip a character repeats while no other clip plays. */
  idle?: string;
  kind?: "ambient" | "directional" | "point";
  intensity?: number;
}

interface Target {
  node: string;
  /** Not set when the animation plays a character's clip. */
  property?: string;
}
interface Change {
  from: Value;
  to: Value;
}
interface Pulse {
  /** Seconds from the event until `to` is reached. */
  length: number;
  ease: Ease;
}
type EventAction = (Change & Pulse) | { clip: string };
export type Animation = Target &
  (
    | { source: "keys"; keys: { time: number; value: Value; ease: Ease }[] }
    | ({ source: "beat"; every: number; offset: number } & EventAction)
    | ({ source: "note"; part?: string } & EventAction)
    | ({ source: "energy"; part: string } & Change)
  );

export interface Framing {
  camera?: { position: number[]; lookAt: number[]; fov: number };
  nodes: Record<string, { position?: number[]; scale?: number; visible?: boolean }>;
}

export interface Scene {
  version: 1;
  /** Seconds. */
  duration: number;
  fps: number;
  background: string;
  nodes: SceneNode[];
  animations: Animation[];
  framing: Partial<Record<Format, Framing>>;
}

const MAX_SECONDS = 300;
const COMMON = ["id", "type", "space", "parent", "position", "rotation", "scale", "opacity", "visible"];
const NODE_FIELDS: Record<NodeType, string[]> = {
  shape: ["shape", "size", "color"],
  text: ["text", "textSize", "color", "align"],
  image: ["src", "size"],
  character: ["src", "idle"],
  light: ["kind", "intensity", "color"],
  group: [],
};

function propertiesOf(type: NodeType): string[] {
  if (type === "light") return ["position", "intensity", "color"];
  return [
    "position",
    "rotation",
    "scale",
    "opacity",
    ...(type === "shape" || type === "text" ? ["color"] : []),
  ];
}

const MB = 1024 * 1024;
const starts = (bytes: Buffer, text: string, at = 0) =>
  bytes.toString("latin1", at, at + text.length) === text;
const isJpeg = (bytes: Buffer) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
const IMAGES: Record<string, (bytes: Buffer) => boolean> = {
  ".png": (bytes) => starts(bytes, "\x89PNG"),
  ".jpg": isJpeg,
  ".jpeg": isJpeg,
  ".webp": (bytes) => starts(bytes, "RIFF") && starts(bytes, "WEBP", 8),
};
const CHARACTERS: typeof IMAGES = { ".glb": (bytes) => starts(bytes, "glTF") };

/** Checks an asset's type, size and content. Returns the names of a character's clips. */
async function checkAsset(
  root: string,
  src: string,
  type: NodeType,
  reader: FieldReader,
  at: FieldPath,
): Promise<string[] | undefined> {
  const types = type === "image" ? IMAGES : CHARACTERS;
  const limit = type === "image" ? 20 : 100;
  const accepted = `Use a ${Object.keys(types).join(", ")} file up to ${limit} MB.`;
  const matches = types[path.extname(src).toLowerCase()];
  const unsupported = (message: string, hint = accepted) => {
    reader.add(at, message, hint, "ASSET_UNSUPPORTED");
    return undefined;
  };
  if (!matches) return unsupported(`${quote(src)} is not a supported ${type} file.`);
  const missing = { code: "ASSET_MISSING", hint: "Check the file name." } as const;
  const absolute = await resolveInside(root, src, reader, at, missing);
  if (!absolute) return undefined;
  const file = await fs.open(absolute);
  try {
    if ((await file.stat()).size > limit * MB) return unsupported(`${quote(src)} is too large.`);
    const { buffer } = await file.read(Buffer.alloc(12), 0, 12, 0);
    if (!matches(buffer)) return unsupported(`The content of ${quote(src)} does not match its file type.`);
    if (type !== "character") return undefined;
    const result = readCharacter(await fs.readFile(absolute));
    if ("problem" in result) return unsupported(`${quote(src)} ${result.problem}`, result.hint);
    return result.clips;
  } finally {
    await file.close();
  }
}

interface ReadNodes {
  nodes: SceneNode[];
  /** The clips of each character whose file can be used. */
  clips: Map<string, string[]>;
  /** Nodes whose file cannot be used, with the reason. */
  broken: Map<string, Issue[]>;
}

async function readNodes(root: string, from: Fields, reader: FieldReader): Promise<ReadNodes> {
  const nodes: SceneNode[] = [];
  const clips: ReadNodes["clips"] = new Map();
  const broken: ReadNodes["broken"] = new Map();
  const places = new Map<string, FieldPath>();
  for (const [i, value] of reader.array(from, "nodes", []).entries()) {
    const at = ["nodes", i];
    const known = NODE_TYPES.find((type) => type === (value as Fields | null)?.type);
    // Without a valid type, accept every field, so one mistake is not reported many times.
    const own = known ? NODE_FIELDS[known] : Object.values(NODE_FIELDS).flat();
    const item = reader.object(value, at, [...COMMON, ...own]);
    if (!item) continue;
    const id = reader.string(item, "id", at, 40, true);
    const type = reader.choice(item, "type", at, NODE_TYPES, true);
    const space = reader.choice(item, "space", at, ["2d", "3d"] as const, true);
    if (id && !/^[A-Za-z][\w-]*$/.test(id)) {
      reader.add(
        [...at, "id"],
        `${quote(id)} is not a valid id.`,
        "Start with a letter, then use letters, numbers, - or _.",
      );
    } else if (id && places.has(id)) {
      reader.add([...at, "id"], `The id ${quote(id)} is used twice.`, "Give each node its own id.");
    }
    if (!id || !type || !space) continue;
    if (space === "2d" && (type === "character" || type === "light")) {
      reader.add([...at, "space"], `A ${type} cannot be 2d.`, "Use: space: 3d");
      continue;
    }
    const size = space === "2d" ? 2 : 3;
    const node: SceneNode = {
      id,
      type,
      space,
      parent: reader.string(item, "parent", at, 40),
      position: reader.vector(item, "position", at, size),
      rotation: reader.vector(item, "rotation", at, 3),
      scale: reader.number(item, "scale", at, { min: 0 }),
      opacity: reader.number(item, "opacity", at, { min: 0, max: 1 }),
      visible: reader.boolean(item, "visible", at),
      color: reader.color(item, "color", at),
    };
    if (type === "shape") {
      node.shape = reader.choice(item, "shape", at, SHAPES[space], true);
      node.size = reader.vector(item, "size", at, size);
    } else if (type === "text") {
      node.text = reader.string(item, "text", at, 500, true);
      node.textSize = reader.number(item, "textSize", at, { above: 0 });
      node.align = reader.choice(item, "align", at, ["left", "center", "right"] as const);
    } else if (type === "light") {
      node.kind = reader.choice(item, "kind", at, ["ambient", "directional", "point"] as const, true);
      node.intensity = reader.number(item, "intensity", at, { min: 0 });
    } else if (type === "image" || type === "character") {
      node.src = reader.string(item, "src", at, 500, true);
      if (type === "image") node.size = reader.vector(item, "size", at, 2);
      if (type === "character") node.idle = reader.string(item, "idle", at, 100);
      if (node.src) {
        const before = reader.issues.length;
        const names = await checkAsset(root, node.src, type, reader, [...at, "src"]);
        if (reader.issues.length > before) broken.set(id, reader.issues.splice(before));
        if (names) clips.set(id, names);
        if (names && node.idle) checkClip(node.idle, names, [...at, "idle"], reader);
      }
    }
    places.set(id, at);
    nodes.push(node);
  }
  checkParents(nodes, places, reader);
  return { nodes, clips, broken };
}

function checkClip(name: string, names: string[], at: FieldPath, reader: FieldReader) {
  if (!names.includes(name)) reader.add(at, `Unknown clip ${quote(name)}.`, suggest(name, names));
}

function checkParents(nodes: SceneNode[], places: Map<string, FieldPath>, reader: FieldReader) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (!node.parent) continue;
    const at = [...places.get(node.id)!, "parent"];
    const parent = byId.get(node.parent);
    if (parent?.type !== "group" || parent.space !== node.space) {
      const groups = nodes.filter((n) => n.type === "group" && n.space === node.space).map((n) => n.id);
      reader.add(at, `${quote(node.parent)} is not a ${node.space} group.`, suggest(node.parent, groups));
      continue;
    }
    const seen = new Set<string>();
    for (let up: SceneNode | undefined = node; up; up = up.parent ? byId.get(up.parent) : undefined) {
      if (seen.has(up.id)) {
        reader.add(at, `The group ${quote(up.id)} contains itself.`, "Remove one of the parent links.");
        break;
      }
      seen.add(up.id);
    }
  }
}

/** Reads one animated value. Its shape depends on the property: a color, a position or a number. */
function readValue(
  item: Fields,
  key: string,
  at: FieldPath,
  property: string,
  space: Space,
  reader: FieldReader,
) {
  const value = item[key];
  const size = property === "position" ? (space === "2d" ? 2 : 3) : property === "rotation" ? 3 : 0;
  if (property === "color" && isColor(value)) return value;
  if (size && isVector(value, size)) return value;
  if (!size && property !== "color") {
    const max = property === "opacity" ? { max: 1 } : {};
    return reader.number(item, key, at, { min: 0, ...max }, true);
  }
  const example = property === "color" ? 'a quoted hex color such as "#7c9cff"' : `${size} numbers in [ ]`;
  const message =
    value === undefined ? `Missing field ${quote(key)}.` : `${quote(value)} is not a valid ${property}.`;
  reader.add([...at, key], message, `Use ${example}.`);
  return undefined;
}

const ANIMATION_FIELDS = [
  "target",
  "keys",
  "on",
  "every",
  "offset",
  "part",
  "from",
  "to",
  "length",
  "ease",
  "clip",
];

function readAnimation(
  value: unknown,
  at: FieldPath,
  nodes: SceneNode[],
  reader: FieldReader,
): Animation | null {
  const item = reader.object(value, at, ANIMATION_FIELDS);
  if (!item) return null;
  const target = reader.string(item, "target", at, 80, true);
  if (!target) return null;
  const [id = "", property, ...rest] = target.split(".");
  const node = nodes.find((n) => n.id === id);
  if (!node) {
    const ids = nodes.map((n) => n.id);
    reader.add([...at, "target"], `Unknown node ${quote(id)}.`, suggest(id, ids));
    return null;
  }

  const usesKeys = item.keys !== undefined;
  if (usesKeys === (item.on !== undefined)) {
    reader.add(
      at,
      "An animation needs either keys or on.",
      "Use keys for fixed times, or on: beat, note or energy.",
    );
    return null;
  }
  const on = usesKeys ? undefined : reader.choice(item, "on", at, EVENTS, true);
  if (!usesKeys && !on) return null;

  // Report fields that would silently do nothing with this kind of animation.
  const change =
    item.clip !== undefined ? ["clip"] : ["from", "to", ...(on === "energy" ? [] : ["length", "ease"])];
  const used = usesKeys
    ? ["target", "keys"]
    : ["target", "on", ...change, ...(on === "beat" ? ["every", "offset"] : ["part"])];
  for (const key of Object.keys(item)) {
    if (ANIMATION_FIELDS.includes(key) && !used.includes(key)) {
      const kind = usesKeys ? "keys" : item.clip !== undefined ? "clip" : `on: ${on}`;
      reader.add([...at, key], `${quote(key)} has no effect with ${kind}.`, "Remove this field.");
    }
  }

  let action: EventAction | Change;
  if (item.clip !== undefined) {
    const clip = reader.string(item, "clip", at, 100);
    if (node.type !== "character" || property !== undefined || on === "energy" || usesKeys) {
      reader.add(
        [...at, "clip"],
        "A clip plays on a character, on beats or notes.",
        "Use the character's id as the target, with on: beat or on: note.",
      );
      return null;
    }
    if (!clip) return null;
    action = { clip };
  } else {
    const accepted = propertiesOf(node.type);
    if (!property || rest.length || !accepted.includes(property)) {
      const name = [property, ...rest].filter(Boolean).join(".");
      const message = name
        ? `${quote(id)} has no property ${quote(name)} to animate.`
        : "The target needs a property.";
      const wanted = accepted.map((p) => `${id}.${p}`);
      reader.add([...at, "target"], message, suggest(target, wanted));
      return null;
    }
    if (usesKeys) return readKeys(item, at, { node: id, property }, node.space, reader);
    const from = readValue(item, "from", at, property, node.space, reader);
    const to = readValue(item, "to", at, property, node.space, reader);
    const length =
      on === "energy" ? 0 : reader.number(item, "length", at, { above: 0, max: MAX_SECONDS }, true);
    const ease = reader.choice(item, "ease", at, EASES) ?? "linear";
    if (from === undefined || to === undefined || length === undefined) return null;
    action = on === "energy" ? { from, to } : { from, to, length, ease };
  }
  const goal: Target = property ? { node: id, property } : { node: id };
  const part = on === "beat" ? undefined : reader.string(item, "part", at, 40);
  if (on === "energy") return { ...goal, source: on, part: part ?? "mix", ...(action as Change) };
  if (on === "note") return { ...goal, source: on, ...(part ? { part } : {}), ...(action as EventAction) };
  const every = reader.number(item, "every", at, { min: 1, integer: true }) ?? 1;
  const offset = reader.number(item, "offset", at, { min: 0, integer: true }) ?? 0;
  return { ...goal, source: "beat", every, offset, ...(action as EventAction) };
}

function readKeys(
  item: Fields,
  at: FieldPath,
  target: Target & { property: string },
  space: Space,
  reader: FieldReader,
): Animation | null {
  const keys: { time: number; value: Value; ease: Ease }[] = [];
  const found = reader.array(item, "keys", at);
  if (Array.isArray(item.keys) && !found.length) {
    reader.add([...at, "keys"], "The list of keys is empty.", "Add: - { time: 0, value: … }");
  }
  for (const [i, value] of found.entries()) {
    const here = [...at, "keys", i];
    const key = reader.object(value, here, ["time", "value", "ease"]);
    if (!key) continue;
    const time = reader.number(key, "time", here, { min: 0, max: MAX_SECONDS }, true);
    const to = readValue(key, "value", here, target.property, space, reader);
    const ease = reader.choice(key, "ease", here, EASES) ?? "linear";
    if (time === undefined || to === undefined) continue;
    const last = keys.at(-1);
    if (last && time <= last.time) {
      reader.add([...here, "time"], "Key times must go up.", `Use a time after ${last.time}.`);
    }
    keys.push({ time, value: to, ease });
  }
  return keys.length ? { ...target, source: "keys", keys } : null;
}

function readFraming(from: Fields, nodes: SceneNode[], reader: FieldReader): Scene["framing"] {
  const framing: Scene["framing"] = {};
  if (from.framing == null) return framing;
  const all = reader.object(from.framing, ["framing"], FORMATS);
  for (const format of FORMATS) {
    if (all?.[format] === undefined) continue;
    const at = ["framing", format];
    const item = reader.object(all[format], at, ["camera", "nodes"]);
    if (!item) continue;
    const view: Framing = { nodes: {} };
    if (item.camera !== undefined) {
      const here = [...at, "camera"];
      const camera = reader.object(item.camera, here, ["position", "lookAt", "fov"]);
      const position = camera && reader.vector(camera, "position", here, 3, true);
      const lookAt = camera && reader.vector(camera, "lookAt", here, 3, true);
      const fov = (camera && reader.number(camera, "fov", here, { min: 1, max: 170 })) ?? 40;
      if (position && lookAt) view.camera = { position, lookAt, fov };
    }
    if (item.nodes !== undefined) {
      const ids = nodes.map((n) => n.id);
      const changes = reader.object(item.nodes, [...at, "nodes"], ids) ?? {};
      for (const node of nodes) {
        if (!Object.hasOwn(changes, node.id)) continue;
        const here = [...at, "nodes", node.id];
        const change = reader.object(changes[node.id], here, ["position", "scale", "visible"]);
        if (!change) continue;
        view.nodes[node.id] = {
          position: reader.vector(change, "position", here, node.space === "2d" ? 2 : 3),
          scale: reader.number(change, "scale", here, { min: 0 }),
          visible: reader.boolean(change, "visible", here),
        };
      }
    }
    framing[format] = view;
  }
  return framing;
}

export interface LoadedScene {
  scene: Scene;
  timing: TimingMap | null;
  warnings: Issue[];
  /** Absolute paths of the files that the scene uses. */
  sources: { root: string; scene: string; audio: string | null; assets: Record<string, string> };
  /** Why nodes were left out. Always empty without `skipBroken`. */
  skipped: Issue[];
}

export interface LoadOptions {
  /** Open the scene without the images and characters that cannot be used, instead of failing. */
  skipBroken?: boolean;
}

async function readScene(
  root: string,
  absolute: string,
  { skipBroken = false }: LoadOptions = {},
): Promise<LoadedScene> {
  const file = relativeTo(root, absolute);
  const { data, lineOf } = await readYaml(absolute, file, "SCENE_INVALID");
  const reader = new FieldReader("SCENE_INVALID", file, lineOf);
  const from = reader.object(
    data,
    [],
    ["version", "duration", "fps", "timing", "background", "nodes", "animations", "framing"],
  );
  if (!from || !reader.version(from)) throw new MotionError(reader.issues);

  const fps = reader.number(from, "fps", [], { min: 1, max: 60, integer: true }) ?? 30;
  const background = reader.color(from, "background", []) ?? "#000000";
  const { nodes, clips, broken } = await readNodes(root, from, reader);
  const skipped = [...broken.values()].flat();
  if (!skipBroken) reader.issues.push(...skipped);
  const placed: { animation: Animation; at: FieldPath }[] = [];
  for (const [i, value] of reader.array(from, "animations", []).entries()) {
    const at = ["animations", i];
    const animation = readAnimation(value, at, nodes, reader);
    if (!animation) continue;
    placed.push({ animation, at });
    const names = clips.get(animation.node);
    if ("clip" in animation && names) checkClip(animation.clip, names, [...at, "clip"], reader);
  }
  const framing = readFraming(from, nodes, reader);

  let timing: TimingMap | null = null;
  let audio: string | null = null;
  const timingFile = reader.string(from, "timing", [], 500);
  if (timingFile) {
    const missing = {
      code: "TIMING_MISSING",
      hint: "Export the track with: flipbook score export.",
    } as const;
    const found = await resolveInside(root, timingFile, reader, ["timing"], missing);
    if (found) {
      try {
        ({ timing, audio } = await readTiming(root, found));
      } catch (error) {
        if (!(error instanceof MotionError)) throw error;
        reader.issues.push(...error.issues);
      }
    }
  } else if (from.timing == null) {
    const needs = placed.find(({ animation }) => animation.source !== "keys");
    if (needs || from.duration === "track") {
      reader.add(
        needs ? [...needs.at, "on"] : ["duration"],
        "This needs a track, but the scene has no timing file.",
        "Export a track, then add: timing: build/beats.json",
        "TIMING_MISSING",
      );
    }
  }
  if (timing) checkParts(placed, timing, reader);
  checkConflicts(placed, reader);
  checkLayouts(placed, framing, reader);

  let duration = timing?.duration ?? 0;
  if (from.duration !== "track") {
    if (typeof from.duration === "string") {
      reader.add(
        ["duration"],
        `${quote(from.duration)} is not a duration.`,
        'Use "track" or a number of seconds.',
      );
    } else {
      duration = reader.number(from, "duration", [], { above: 0, max: MAX_SECONDS }, true) ?? 0;
    }
  } else if (duration > MAX_SECONDS) {
    reader.add(["duration"], "The track is too long.", `Use a track of at most ${MAX_SECONDS} seconds.`);
  }
  if (reader.issues.length) throw new MotionError(reader.issues);

  const animations = placed.map(({ animation }) => animation);
  const needsCamera = nodes.some((node) => node.space === "3d" && node.type !== "light");
  const warnings = FORMATS.flatMap((format): Issue[] => {
    const own = framing[format];
    if (own && (own.camera || !needsCamera)) return [];
    const other = FORMATS.find((name) => framing[name]?.camera);
    const camera = other ? `the camera of ${other}` : "a default camera";
    return [
      {
        code: "FRAMING_DEFAULTED",
        message: `There is no ${own ? "camera" : "framing"} for ${format}, so it uses ${needsCamera ? camera : "the scene's own layout"}.`,
        hint: own ? "Add a camera to choose the view." : "Add framing to choose the camera and layout.",
        file,
        path: own ? `framing.${format}.camera` : `framing.${format}`,
      },
    ];
  });
  const usable = nodes.filter((node) => !broken.has(node.id));
  return {
    scene: { version: 1, duration, fps, background, nodes: usable, animations, framing },
    timing,
    warnings,
    sources: {
      root,
      scene: absolute,
      audio,
      assets: Object.fromEntries(usable.flatMap(({ src }) => (src ? [[src, path.resolve(root, src)]] : []))),
    },
    skipped: skipBroken ? skipped : [],
  };
}

/** A finished animation keeps its last value, so two of them on one value would always compete. */
function checkConflicts(placed: { animation: Animation; at: FieldPath }[], reader: FieldReader) {
  const first = new Map<string, FieldPath>();
  for (const { animation, at } of placed) {
    if (!animation.property) continue;
    const target = `${animation.node}.${animation.property}`;
    const other = first.get(target);
    if (other) {
      reader.add(
        [...at, "target"],
        `${formatPath(other)} and ${formatPath(at)} both change ${quote(target)}.`,
        "Keep one of them, or put the node in a group and animate the group.",
      );
    } else {
      first.set(target, at);
    }
  }
}

/** An animation decides where its node is, so a layout for the same node would silently do nothing. */
function checkLayouts(
  placed: { animation: Animation; at: FieldPath }[],
  framing: Scene["framing"],
  reader: FieldReader,
) {
  for (const { animation, at } of placed) {
    if (animation.property !== "position") continue;
    for (const format of FORMATS) {
      if (!framing[format]?.nodes[animation.node]?.position) continue;
      reader.add(
        ["framing", format, "nodes", animation.node, "position"],
        `This has no effect, because ${formatPath(at)} changes the position of ${quote(animation.node)}.`,
        "Put the node in a group, then set the group's position here.",
      );
    }
  }
}

function checkParts(
  placed: { animation: Animation; at: FieldPath }[],
  timing: TimingMap,
  reader: FieldReader,
) {
  const noteParts = [...new Set(timing.notes.map((note) => note.part))];
  const energyParts = ["mix", ...Object.keys(timing.energy.parts)];
  for (const { animation, at } of placed) {
    if (animation.source !== "note" && animation.source !== "energy") continue;
    const parts = animation.source === "note" ? noteParts : energyParts;
    if (animation.part !== undefined && !parts.includes(animation.part)) {
      reader.add([...at, "part"], `Unknown part ${quote(animation.part)}.`, suggest(animation.part, parts));
    }
  }
}

/** Loads one scene: the given file, or the first scene of a project. Throws `MotionError` with every mistake. */
export async function loadScene(input: string, options?: LoadOptions): Promise<LoadedScene> {
  const { root, scenes, issues } = await locate(input);
  if (issues.length) throw new MotionError(issues);
  if (!scenes[0]) {
    throw new MotionError([
      {
        code: "PROJECT_INVALID",
        message: "The project has no scenes.",
        hint: "Add a scene to the scenes list.",
        file: "project.yml",
        path: "scenes",
      },
    ]);
  }
  return readScene(root, scenes[0], options);
}

export interface CheckResult {
  ok: boolean;
  project: Project | null;
  /** Checked scene files, relative to the project folder. */
  files: string[];
  errors: Issue[];
  warnings: Issue[];
}

/** Checks a whole project, or one scene, and reports the mistakes in every file together. */
export async function checkProject(input: string): Promise<CheckResult> {
  const result: CheckResult = { ok: false, project: null, files: [], errors: [], warnings: [] };
  const collect = (error: unknown) => {
    if (!(error instanceof MotionError)) throw error;
    result.errors.push(...error.issues);
  };
  try {
    const { root, project, scenes, issues } = await locate(input);
    result.project = project;
    result.errors.push(...issues);
    for (const scene of scenes) {
      result.files.push(relativeTo(root, scene));
      await readScene(root, scene).then(({ warnings }) => result.warnings.push(...warnings), collect);
    }
  } catch (error) {
    collect(error);
  }
  result.ok = result.errors.length === 0;
  return result;
}
