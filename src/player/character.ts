import {
  type AnimationAction,
  AnimationClip,
  AnimationMixer,
  type Group,
  LoopOnce,
  type Material,
  MathUtils,
  Mesh,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { ClipState, NodeState } from "../evaluate.js";

/** Seconds for one movement to blend into the next, so a character never jumps between two poses. */
const BLEND_IN = 0.1;
const BLEND_OUT = 0.25;

export interface Character {
  object: Group;
  materials: Material[];
  /** Sets the pose for one moment. Earlier poses have no effect on it. */
  pose(state: NodeState): void;
}

export async function loadCharacter(url: string): Promise<Character> {
  const { scene, animations } = await new GLTFLoader().loadAsync(url);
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
    materials: [...materials],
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
