import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  type Group,
  LoadingManager,
  LoopOnce,
  type Material,
  MathUtils,
  Mesh,
} from "three";
import { type GLTF, GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ClipState, NodeState } from "../evaluate.js";

/** Seconds for one movement to blend into the next, so a character never jumps between two poses. */
const BLEND_IN = 0.1;
const BLEND_OUT = 0.25;

/** A material, with the opacity that it has in its own file. */
export interface Fading {
  material: Material;
  opacity: number;
  transparent: boolean;
}
export const fading = (material: Material): Fading => {
  const { opacity, transparent } = material;
  return { material, opacity, transparent };
};

export interface Character {
  object: Group;
  materials: Fading[];
  /** Sets the pose for one moment. Earlier poses have no effect on it. */
  pose(state: NodeState): void;
}

/** A picture inside a character that the browser cannot show. */
export class PictureError extends Error {}

interface TextureUse {
  name?: string;
  source?: number;
  extensions?: Record<string, { source?: number }>;
}
interface GltfJson {
  materials?: unknown[];
  textures?: TextureUse[];
  images?: { name?: string }[];
}

/** The numbers of all textures in a material. They are in fields such as `baseColorTexture`. */
function texturesIn(value: unknown): number[] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]) => {
    const { index } = (item ?? {}) as { index?: unknown };
    return /texture$/i.test(key) && typeof index === "number" ? [index] : texturesIn(item);
  });
}

/** Three.js leaves out a picture that it cannot load, and the character would turn white. */
async function checkPictures({ parser }: GLTF) {
  const { materials, textures = [], images = [] } = parser.json as GltfJson;
  for (const index of new Set(texturesIn(materials))) {
    if (await parser.getDependency("texture", index)) continue;
    const { name, source, extensions = {} } = textures[index] ?? {};
    const image =
      source ?? Object.values(extensions).find((extension) => extension.source !== undefined)?.source;
    throw new PictureError(images[image ?? -1]?.name || name || `number ${(image ?? index) + 1}`);
  }
}

/** Page rules allow `blob:` addresses but not `data:` ones, which a character file may use inside. */
function insideFiles() {
  const made: string[] = [];
  const manager = new LoadingManager().setURLModifier((url) => {
    const [, type = "", base64, data = ""] = /^data:([^;,]*)[^,]*?(;base64)?,(.*)$/is.exec(url) ?? [];
    if (!data) return url;
    const text = base64 ? atob(data) : decodeURIComponent(data);
    const blob = new Blob([Uint8Array.from(text, (character) => character.charCodeAt(0))], { type });
    made.push(URL.createObjectURL(blob));
    return made.at(-1)!;
  });
  return { manager, free: () => made.forEach((url) => URL.revokeObjectURL(url)) };
}

async function loadGltf(url: string): Promise<GLTF> {
  const { manager, free } = insideFiles();
  try {
    const gltf = await new GLTFLoader(manager).loadAsync(url);
    await checkPictures(gltf);
    return gltf;
  } finally {
    free();
  }
}

export async function loadCharacter(url: string): Promise<Character> {
  const gltf = await loadGltf(url);
  const { scene, animations } = gltf;
  const materials = new Set<Material>();
  scene.traverse((part) => {
    // A skinned mesh measures itself in the first pose drawn, then could vanish in another one.
    part.frustumCulled = false;
    if (!(part instanceof Mesh)) return;
    for (const material of [part.material].flat() as Material[]) materials.add(material);
  });

  const mixer = new AnimationMixer(scene);
  // The same clip can play in more than one layer, for example when a jump interrupts a jump.
  // Every action always runs, with a weight of 0 if unused, so they are mixed in a fixed order.
  const layer = () => {
    const actions = new Map<string, AnimationAction>();
    for (const clip of animations) {
      if (actions.has(clip.name)) continue;
      const copy = new AnimationClip(clip.name, clip.duration, clip.tracks);
      const action = mixer.clipAction(copy).setLoop(LoopOnce, 1).play();
      actions.set(clip.name, action);
    }
    return actions;
  };
  const layers = { idle: layer(), before: layer(), clip: layer() };

  return {
    object: scene,
    materials: [...materials].map(fading),
    pose({ clip, clipBefore, idle }) {
      for (const actions of Object.values(layers)) {
        for (const action of actions.values()) action.setEffectiveWeight(0);
      }
      const set = (actions: Map<string, AnimationAction>, state: ClipState, weight: number, loop = false) => {
        const action = actions.get(state.name);
        if (!action) return;
        const { duration } = action.getClip();
        action.time = loop && duration > 0 ? state.time % duration : Math.min(state.time, duration);
        action.setEffectiveWeight(weight);
      };
      /** How much of a clip is seen. Without an idle clip, it keeps its last pose. */
      const presence = (actions: Map<string, AnimationAction>, state?: ClipState) => {
        if (!state) return 0;
        if (!idle) return 1;
        const duration = actions.get(state.name)?.getClip().duration ?? 0;
        return 1 - MathUtils.smoothstep(state.time - duration, 0, BLEND_OUT);
      };
      const started = clip && (clipBefore || idle) ? MathUtils.smoothstep(clip.time, 0, BLEND_IN) : 1;
      const now = presence(layers.clip, clip) * started;
      const before = clip ? presence(layers.before, clipBefore) * (1 - started) : 0;
      if (idle) set(layers.idle, idle, 1 - now - before, true);
      if (clipBefore) set(layers.before, clipBefore, before);
      if (clip) set(layers.clip, clip, now);
      // Zero seconds pass: this only applies the times and weights above.
      mixer.update(0);
    },
  };
}
