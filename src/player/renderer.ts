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
  type Texture,
  TextureLoader,
  WebGLRenderer,
} from "three";
import type { NodeState, SceneState } from "../evaluate.js";
import type { Scene, SceneNode } from "../scene.js";
import { type Character, loadCharacter } from "./character.js";
import { drawText, loadFont } from "./text.js";

export interface RendererOptions {
  /** Pixels. */
  width: number;
  height: number;
  /** Where the browser finds an image or character named in the scene. */
  assetUrl?: (src: string) => string;
}

export interface Renderer {
  draw(state: SceneState): void;
  dispose(): void;
}

interface Drawn {
  node: SceneNode;
  object: Object3D;
  /** With the opacity that each material has in its own file. */
  materials: { material: Material; opacity: number; transparent: boolean }[];
  character?: Character;
}

/**
 * Draws a scene with Three.js: first the 3D nodes, then the 2D nodes over them.
 *
 * 3D nodes use meters. 2D nodes are drawn in the order of the scene. Their positions go from -1 to 1
 * across the frame. Their sizes use one unit in both directions, half of the frame's shorter side, so
 * a circle stays round in every format. Positions inside a 2D group use that unit too, so a group
 * keeps its shape.
 */
export async function createRenderer(
  canvas: HTMLCanvasElement,
  scene: Scene,
  { width, height, assetUrl = (src) => src }: RendererOptions,
): Promise<Renderer> {
  const unit = Math.min(width, height) / 2;
  const [right, top] = [width / 2 / unit, height / 2 / unit];
  const images = new Map<string, Texture>();
  const characters = new Map<string, Character>();
  const failed = (type: string, src: string) => () => {
    throw new Error(`The ${type} ${JSON.stringify(src)} could not be loaded.`);
  };
  if (scene.nodes.some((node) => node.type === "text")) await loadFont();
  await Promise.all(
    scene.nodes.map(async ({ id, type, src }) => {
      if (!src) return;
      if (type === "character") {
        characters.set(id, await loadCharacter(assetUrl(src)).catch(failed(type, src)));
        return;
      }
      const texture = await new TextureLoader().loadAsync(assetUrl(src)).catch(failed(type, src));
      texture.colorSpace = SRGBColorSpace;
      images.set(id, texture);
    }),
  );

  const webgl = new WebGLRenderer({ canvas, antialias: true });
  webgl.setPixelRatio(1);
  webgl.setSize(width, height, false);
  webgl.autoClear = false;
  const sharpness = webgl.capabilities.getMaxAnisotropy();
  const flat = new Stage();
  const flatCamera = new OrthographicCamera(-right, right, top, -top, -1000, 1000);
  const deep = new Stage();
  const deepCamera = new PerspectiveCamera(40, width / height, 0.05, 500);

  const paint = (node: SceneNode): { geometry: BufferGeometry; texture?: Texture } => {
    if (node.type === "text") {
      const text = drawText(node, unit);
      const geometry = new PlaneGeometry(text.width, text.height).translate(text.offset, 0, 0);
      return { geometry, texture: new CanvasTexture(text.canvas) };
    }
    if (node.type === "image") {
      const texture = images.get(node.id)!;
      const { width: w, height: h } = texture.image as HTMLImageElement;
      return { geometry: new PlaneGeometry(...((node.size ?? [w / h, 1]) as [number, number])), texture };
    }
    const [w = 1, h = 1, d = 1] = node.size ?? [];
    if (node.shape === "box") return { geometry: new BoxGeometry(w, h, d) };
    if (node.shape === "sphere") return { geometry: new SphereGeometry(0.5, 64, 32).scale(w, h, d) };
    if (node.shape === "circle") return { geometry: new CircleGeometry(0.5, 128).scale(w, h, 1) };
    return { geometry: new PlaneGeometry(w, h) };
  };

  const build = (node: SceneNode, order: number): Drawn => {
    if (node.type === "group") return { node, object: new Object3D(), materials: [] };
    if (node.type === "light") {
      const lights = { ambient: AmbientLight, directional: DirectionalLight, point: PointLight };
      return { node, object: new lights[node.kind ?? "directional"](), materials: [] };
    }
    const character = characters.get(node.id);
    if (character) {
      const materials = character.materials.map((material) => {
        const { opacity, transparent } = material;
        return { material, opacity, transparent };
      });
      // The model keeps its own position and scale inside this object.
      const object = new Object3D().add(character.object);
      return { node, object, materials, character };
    }
    const { geometry, texture } = paint(node);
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
    const object = new Mesh(geometry, material);
    if (is2d) object.renderOrder = order;
    return { node, object, materials: [{ material, opacity: 1, transparent: material.transparent }] };
  };

  const drawn = new Map(scene.nodes.map((node, order) => [node.id, build(node, order)]));
  for (const { node, object } of drawn.values()) {
    (node.parent ? drawn.get(node.parent)!.object : node.space === "2d" ? flat : deep).add(object);
  }
  const has3d = scene.nodes.some((node) => node.space === "3d");
  if (has3d && !scene.nodes.some((node) => node.type === "light")) {
    // Without any light, everything in 3D would be black.
    const sun = new DirectionalLight("#ffffff", 2.5);
    sun.position.set(2, 4, 3);
    deep.add(new AmbientLight("#ffffff", 1), sun);
  }

  const background = new Color();
  return {
    draw(state) {
      const states = new Map(state.nodes.map((node) => [node.id, node]));
      const opacity = (node: NodeState, parent?: string): number => {
        const group = parent === undefined ? undefined : states.get(parent);
        return node.opacity * (group ? opacity(group, drawn.get(parent!)!.node.parent) : 1);
      };
      for (const { node, object, materials, character } of drawn.values()) {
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
      for (const stage of [flat, deep]) {
        stage.traverse((object) => {
          if (!(object instanceof Mesh)) return;
          (object.geometry as BufferGeometry).dispose();
          for (const material of [object.material].flat() as (Material & { map?: Texture | null })[]) {
            material.map?.dispose();
            material.dispose();
          }
        });
      }
      webgl.dispose();
      // Browsers allow only a few contexts, so give this one back now. The canvas cannot be used again.
      webgl.forceContextLoss();
    },
  };
}
