import {
  AmbientLight,
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  FrontSide,
  Light,
  type Material,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Scene as Stage,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  WebGLRenderer,
} from "three";
import type { NodeState, SceneState } from "../evaluate.js";
import type { Scene, SceneNode } from "../scene.js";
import { quote } from "../fields.js";
import type { Issue } from "../issues.js";
import { type Character, type Fading, fading, loadCharacter, PictureError } from "./character.js";
import { drawText, loadFont } from "./text.js";

export interface RendererOptions {
  /** Pixels. */
  width: number;
  height: number;
  /** Where the browser finds an image or character named in the scene. */
  assetUrl?: (src: string) => string;
}

export interface Renderer {
  /**
   * Changes the scene. Files, shapes and texts that stay the same are kept, so a change of values
   * does not wait for anything. `show` is called at the moment when the new scene takes the place of
   * the old one. It is not called when a newer `load` came first.
   */
  load(scene: Scene, show?: () => void): Promise<{ problems: Issue[] }>;
  draw(state: SceneState): void;
  dispose(): void;
  readonly view: View;
}

/** What is on the canvas, for the functions that work with the pointer. */
export interface View {
  drawn: ReadonlyMap<string, Drawn>;
  /** The node that each part of the picture belongs to. */
  owners: WeakMap<Object3D, Drawn>;
  flat: Stage;
  deep: Stage;
  flatCamera: OrthographicCamera;
  deepCamera: PerspectiveCamera;
  /** Half of the frame, in 2D units. */
  right: number;
  top: number;
}

export interface Drawn {
  node: SceneNode;
  /** Its place in the scene. */
  order: number;
  /** Changes when the object must be made again. */
  key: string;
  object: Object3D;
  materials: Fading[];
  character?: Character;
  /** How much of it was seen in the last picture, with its groups. Zero when hidden. */
  seen: number;
}

/** A file of the scene, or why it cannot be shown. */
interface Loaded {
  texture?: Texture;
  character?: Character;
  problem?: Issue;
}

/** Longest wait for the graphics card to get ready. After that, the first picture may take longer. */
const PREPARE_MS = 3000;

function freeObject(object: Object3D, freeTextures: boolean) {
  object.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    (part.geometry as BufferGeometry).dispose();
    for (const material of [part.material].flat() as Material[]) {
      if (freeTextures) {
        for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

async function loadFile({ type, src = "" }: SceneNode, url: string): Promise<Loaded> {
  try {
    if (type === "character") return { character: await loadCharacter(url) };
    const texture = await new TextureLoader().loadAsync(url);
    texture.colorSpace = SRGBColorSpace;
    return { texture };
  } catch (error) {
    const problem: Issue =
      error instanceof PictureError
        ? {
            code: "ASSET_UNSUPPORTED",
            message: `The character ${quote(src)} has a picture that cannot be shown: ${quote(error.message)}.`,
            hint: "Export the character again, with PNG or JPEG pictures.",
          }
        : {
            code: "ASSET_UNSUPPORTED",
            message: `The ${type} ${quote(src)} could not be loaded.`,
            hint: "Check that the file opens in another program.",
          };
    return { problem };
  }
}

/**
 * Draws a scene with Three.js: first the 3D nodes, then the 2D nodes over them.
 *
 * 3D nodes use meters. 2D nodes are drawn in the order of the scene. Their positions go from -1 to 1
 * across the frame. Their sizes use one unit in both directions, half of the frame's shorter side, so
 * a circle stays round in every format. Positions inside a 2D group use that unit too, so a group
 * keeps its shape.
 */
export function createRenderer(
  canvas: HTMLCanvasElement,
  { width, height, assetUrl = (src) => src }: RendererOptions,
): Renderer {
  const unit = Math.min(width, height) / 2;
  const [right, top] = [width / 2 / unit, height / 2 / unit];
  const webgl = new WebGLRenderer({ canvas, antialias: true });
  webgl.setPixelRatio(1);
  webgl.setSize(width, height, false);
  webgl.autoClear = false;
  const sharpness = webgl.capabilities.getMaxAnisotropy();
  const flat = new Stage();
  const flatCamera = new OrthographicCamera(-right, right, top, -top, -1000, 1000);
  const deep = new Stage();
  const deepCamera = new PerspectiveCamera(40, width / height, 0.05, 500);
  const owners: View["owners"] = new WeakMap();
  // By itself, Three.js decides between equal distances by age. After an edit, the preview would then
  // differ from an export, which makes every object again. The order of the scene is always the same.
  const orderOf = (object: Object3D) => owners.get(object)?.order ?? 0;
  webgl.setOpaqueSort(
    (a, b) =>
      a.renderOrder - b.renderOrder ||
      orderOf(a.object) - orderOf(b.object) ||
      a.material.id - b.material.id ||
      a.z - b.z ||
      a.id - b.id,
  );
  webgl.setTransparentSort(
    (a, b) =>
      a.renderOrder - b.renderOrder || b.z - a.z || orderOf(a.object) - orderOf(b.object) || a.id - b.id,
  );

  const files = new Map<string, { ready: Promise<unknown>; loaded?: Loaded }>();
  let drawn = new Map<string, Drawn>();
  let has3d = false;
  let fontReady = false;
  let started = false;
  let newest = 0;
  let disposed = false;

  const paint = (node: SceneNode, image?: Texture): { geometry: BufferGeometry; texture?: Texture } => {
    if (node.type === "text") {
      const text = drawText(node, unit);
      const geometry = new PlaneGeometry(text.width, text.height).translate(text.offset, 0, 0);
      return { geometry, texture: new CanvasTexture(text.canvas) };
    }
    if (image) {
      const { width: w, height: h } = image.image as HTMLImageElement;
      return {
        geometry: new PlaneGeometry(...((node.size ?? [w / h, 1]) as [number, number])),
        texture: image,
      };
    }
    const [w = 1, h = 1, d = 1] = node.size ?? [];
    if (node.shape === "box") return { geometry: new BoxGeometry(w, h, d) };
    if (node.shape === "sphere") return { geometry: new SphereGeometry(0.5, 64, 32).scale(w, h, d) };
    if (node.shape === "circle") return { geometry: new CircleGeometry(0.5, 128).scale(w, h, 1) };
    return { geometry: new PlaneGeometry(w, h) };
  };

  const make = (
    node: SceneNode,
    { texture: image, character, problem }: Loaded,
  ): Pick<Drawn, "object" | "materials" | "character"> => {
    // A node whose file cannot be shown keeps its place, but nothing is drawn.
    if (node.type === "group" || problem) return { object: new Object3D(), materials: [] };
    if (node.type === "light") {
      const lights = { ambient: AmbientLight, directional: DirectionalLight, point: PointLight };
      return { object: new lights[node.kind ?? "directional"](), materials: [] };
    }
    if (character) {
      // The model keeps its own position and scale inside this object.
      return { object: new Object3D().add(character.object), materials: character.materials, character };
    }
    const { geometry, texture } = paint(node, image);
    if (texture) texture.anisotropy = sharpness;
    const map = texture ? { map: texture } : {};
    const is2d = node.space === "2d";
    const material =
      !is2d && node.type === "shape"
        ? new MeshLambertMaterial({
            // The back of a solid would show through its front while it fades.
            side: node.shape === "plane" ? DoubleSide : FrontSide,
          })
        : new MeshBasicMaterial({
            ...map,
            transparent: true,
            side: DoubleSide,
            depthWrite: false,
            depthTest: !is2d,
          });
    return { object: new Mesh(geometry, material), materials: [fading(material)] };
  };

  /** Frees what belongs to one node. Pictures and characters belong to `files`. */
  const free = ({ node, object, character }: Drawn) => {
    if (!character) freeObject(object, node.type === "text");
    if (object instanceof Light) object.dispose();
  };
  const freeFile = ({ texture, character }: Loaded) => {
    texture?.dispose();
    if (character) freeObject(character.object, true);
  };

  /** The file of each node. A character that is used twice needs two copies, one for each pose. */
  const filesOf = (scene: Scene) => {
    const uses = new Map<string, number>();
    const keys = new Map<string, string>();
    for (const { id, type, src } of scene.nodes) {
      if (!src) continue;
      const file = JSON.stringify([type, assetUrl(src)]);
      const use = type === "character" ? (uses.get(file) ?? 0) : 0;
      uses.set(file, use + 1);
      keys.set(id, `${file} ${use}`);
    }
    return keys;
  };

  const swap = (scene: Scene, keys: Map<string, string>) => {
    const before = drawn;
    drawn = new Map();
    const all = scene.nodes.map((node, order) => {
      const { id, type, space, kind, shape, size, text, textSize, align } = node;
      const file = keys.get(id);
      const key = JSON.stringify([type, space, kind, shape, size, text, textSize, align, file]);
      const old = before.get(id);
      let item: Drawn;
      if (old?.key === key) {
        item = Object.assign(old, { node, order });
        before.delete(id);
      } else {
        item = { node, order, key, seen: 0, ...make(node, (file && files.get(file)?.loaded) || {}) };
        item.object.traverse((part) => owners.set(part, item));
      }
      item.object.renderOrder = space === "2d" ? order : 0;
      drawn.set(id, item);
      return item;
    });
    for (const item of before.values()) free(item);
    flat.clear();
    deep.clear();
    for (const { object } of all) object.removeFromParent();
    for (const { node, object } of all) {
      (node.parent ? drawn.get(node.parent)!.object : node.space === "2d" ? flat : deep).add(object);
    }
    has3d = scene.nodes.some((node) => node.space === "3d");
    if (has3d && !scene.nodes.some((node) => node.type === "light")) {
      // Without any light, everything in 3D would be black.
      const sun = new DirectionalLight("#ffffff", 2.5);
      sun.position.set(2, 4, 3);
      deep.add(new AmbientLight("#ffffff", 1), sun);
    }
    const used = new Set(keys.values());
    for (const [key, { loaded }] of files) {
      if (used.has(key)) continue;
      files.delete(key);
      if (loaded) freeFile(loaded);
    }
  };

  /** Sends pictures and drawing programs to the graphics card, so that the first picture is not late. */
  const prepare = async (objects: Object3D[], target?: Stage) => {
    const work = objects.map((object) => {
      object.traverse((part) => {
        if (!(part instanceof Mesh)) return;
        for (const material of [part.material].flat() as Material[]) {
          for (const value of Object.values(material)) if (value instanceof Texture) webgl.initTexture(value);
        }
      });
      return webgl.compileAsync(object, object === flat ? flatCamera : deepCamera, target);
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, PREPARE_MS)));
    await Promise.race([Promise.all(work), late]);
    clearTimeout(timer);
  };

  const background = new Color();
  return {
    get view() {
      return { drawn, owners, flat, deep, flatCamera, deepCamera, right, top };
    },
    async load(scene, show) {
      const own = ++newest;
      const superseded = () => disposed || own !== newest;
      const keys = filesOf(scene);
      const added: string[] = [];
      for (const node of scene.nodes) {
        const key = keys.get(node.id);
        if (!key || files.has(key)) continue;
        const file: { ready: Promise<unknown>; loaded?: Loaded } = { ready: Promise.resolve() };
        file.ready = loadFile(node, assetUrl(node.src!)).then((loaded) => {
          // Nobody needs it any more.
          if (files.get(key) !== file) freeFile(loaded);
          else file.loaded = loaded;
        });
        files.set(key, file);
        added.push(key);
      }
      const waiting = [...keys.values()].flatMap((key) => {
        const { ready, loaded } = files.get(key)!;
        return loaded ? [] : [ready];
      });
      if (!fontReady && scene.nodes.some((node) => node.type === "text")) {
        waiting.push(loadFont().then(() => (fontReady = true)));
      }
      if (waiting.length) await Promise.all(waiting);
      const problems = () => [
        ...new Set([...keys.values()].flatMap((key) => files.get(key)?.loaded?.problem ?? [])),
      ];
      if (superseded()) return { problems: problems() };
      if (started && added.length) {
        const models = added.flatMap((key) => files.get(key)?.loaded?.character?.object ?? []);
        if (models.length) await prepare(models, deep);
        if (superseded()) return { problems: problems() };
      }
      swap(scene, keys);
      show?.();
      if (!started) {
        started = true;
        await prepare([deep, flat]);
      }
      return { problems: problems() };
    },
    draw(state) {
      const states = new Map(state.nodes.map((node) => [node.id, node]));
      const opacity = (node: NodeState, parent?: string): number => {
        const group = parent === undefined ? undefined : states.get(parent);
        return node.opacity * (group ? opacity(group, drawn.get(parent!)!.node.parent) : 1);
      };
      const isShown = (node: NodeState, parent?: string): boolean => {
        const group = parent === undefined ? undefined : states.get(parent);
        return node.visible && (!group || isShown(group, drawn.get(parent!)!.node.parent));
      };
      for (const item of drawn.values()) {
        const { node, object, materials, character } = item;
        const now = states.get(node.id)!;
        const [x = 0, y = 0, z = 0] = now.position;
        if (node.space === "2d" && !node.parent) object.position.set(x * right, y * top, 0);
        else object.position.set(x, y, z);
        const [rx = 0, ry = 0, rz = 0] = now.rotation.map(MathUtils.degToRad);
        object.rotation.set(rx, ry, rz);
        object.scale.setScalar(now.scale);
        object.visible = now.visible;
        if (object instanceof Light) {
          object.intensity = now.intensity ?? 1;
          (object as Light).color.set(now.color ?? "#ffffff");
        }
        character?.pose(now);
        const seen = opacity(now, node.parent);
        item.seen = isShown(now, node.parent) ? seen : 0;
        for (const { material, opacity: own, transparent } of materials) {
          material.opacity = own * seen;
          const mustBlend = transparent || seen < 1;
          if (material.transparent !== mustBlend) {
            material.transparent = mustBlend;
            material.needsUpdate = true;
          }
          if (now.color) (material as MeshBasicMaterial | MeshLambertMaterial).color.set(now.color);
        }
      }
      webgl.setClearColor(background.set(state.background), 1);
      webgl.clear();
      if (has3d) {
        const { position, lookAt, fov } = state.camera;
        deepCamera.position.set(...(position as [number, number, number]));
        deepCamera.lookAt(...(lookAt as [number, number, number]));
        deepCamera.fov = fov;
        deepCamera.updateProjectionMatrix();
        webgl.render(deep, deepCamera);
      }
      webgl.render(flat, flatCamera);
    },
    dispose() {
      disposed = true;
      for (const item of drawn.values()) free(item);
      for (const { loaded } of files.values()) if (loaded) freeFile(loaded);
      files.clear();
      webgl.dispose();
      // Browsers allow only a few contexts, so give this one back now. The canvas cannot be used again.
      webgl.forceContextLoss();
    },
  };
}
