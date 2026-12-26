import {
  type BufferGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  DoubleSide,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  OrthographicCamera,
  PlaneGeometry,
  Scene as Stage,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  WebGLRenderer,
} from "three";
import type { NodeState, SceneState } from "../evaluate.js";
import type { Scene, SceneNode } from "../scene.js";
import { drawText, loadFont } from "./text.js";

export interface RendererOptions {
  /** Pixels. */
  width: number;
  height: number;
  /** Where the browser finds an image named in the scene. */
  assetUrl?: (src: string) => string;
}

export interface Renderer {
  draw(state: SceneState): void;
  dispose(): void;
}

interface Drawn {
  node: SceneNode;
  object: Object3D;
  material?: MeshBasicMaterial;
}

/**
 * Draws 2D nodes with Three.js, in the order of the scene.
 *
 * A position goes from -1 to 1 across the frame. Sizes use one unit in both directions, half of the
 * frame's shorter side, so a circle stays round in every format. Positions inside a group use that
 * unit too, so a group keeps its shape.
 */
export async function createRenderer(
  canvas: HTMLCanvasElement,
  scene: Scene,
  { width, height, assetUrl = (src) => src }: RendererOptions,
): Promise<Renderer> {
  const unit = Math.min(width, height) / 2;
  const [right, top] = [width / 2 / unit, height / 2 / unit];
  const nodes = scene.nodes.filter((node) => node.space === "2d");
  if (nodes.some((node) => node.type === "text")) await loadFont();
  const images = new Map<string, Texture>();
  await Promise.all(
    nodes.map(async ({ src }) => {
      if (!src || images.has(src)) return;
      const texture = await new TextureLoader().loadAsync(assetUrl(src)).catch(() => {
        throw new Error(`The image ${JSON.stringify(src)} could not be loaded.`);
      });
      texture.colorSpace = SRGBColorSpace;
      images.set(src, texture);
    }),
  );

  const webgl = new WebGLRenderer({ canvas, antialias: true });
  webgl.setPixelRatio(1);
  webgl.setSize(width, height, false);
  const sharpness = webgl.capabilities.getMaxAnisotropy();
  const stage = new Stage();
  const camera = new OrthographicCamera(-right, right, top, -top, -1000, 1000);

  const paint = (node: SceneNode): { geometry: BufferGeometry; texture?: Texture } => {
    if (node.type === "text") {
      const text = drawText(node, unit);
      const geometry = new PlaneGeometry(text.width, text.height).translate(text.offset, 0, 0);
      return { geometry, texture: new CanvasTexture(text.canvas) };
    }
    if (node.type === "image") {
      const texture = images.get(node.src!)!;
      const { width: w, height: h } = texture.image as HTMLImageElement;
      return { geometry: new PlaneGeometry(...((node.size ?? [w / h, 1]) as [number, number])), texture };
    }
    const [w, h] = (node.size ?? [1, 1]) as [number, number];
    if (node.shape === "circle") return { geometry: new CircleGeometry(0.5, 128).scale(w, h, 1) };
    return { geometry: new PlaneGeometry(w, h) };
  };

  const drawn = new Map<string, Drawn>();
  for (const [order, node] of nodes.entries()) {
    if (node.type === "group") {
      drawn.set(node.id, { node, object: new Object3D() });
      continue;
    }
    const { geometry, texture } = paint(node);
    if (texture) texture.anisotropy = sharpness;
    const material = new MeshBasicMaterial({
      ...(texture ? { map: texture } : {}),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: DoubleSide,
    });
    const object = new Mesh(geometry, material);
    object.renderOrder = order;
    drawn.set(node.id, { node, object, material });
  }
  for (const { node, object } of drawn.values()) {
    (node.parent ? drawn.get(node.parent)!.object : stage).add(object);
  }

  const background = new Color();
  return {
    draw(state) {
      const states = new Map(state.nodes.map((node) => [node.id, node]));
      const opacity = (node: NodeState, parent?: string): number => {
        const group = parent === undefined ? undefined : states.get(parent);
        return node.opacity * (group ? opacity(group, drawn.get(parent!)!.node.parent) : 1);
      };
      for (const { node, object, material } of drawn.values()) {
        const now = states.get(node.id)!;
        const [x = 0, y = 0] = now.position;
        if (node.parent) object.position.set(x, y, 0);
        else object.position.set(x * right, y * top, 0);
        const [rx = 0, ry = 0, rz = 0] = now.rotation.map(MathUtils.degToRad);
        object.rotation.set(rx, ry, rz);
        object.scale.setScalar(now.scale);
        object.visible = now.visible;
        if (!material) continue;
        material.opacity = opacity(now, node.parent);
        if (now.color) material.color.set(now.color);
      }
      webgl.setClearColor(background.set(state.background), 1);
      webgl.render(stage, camera);
    },
    dispose() {
      for (const { object, material } of drawn.values()) {
        if (object instanceof Mesh) (object.geometry as BufferGeometry).dispose();
        material?.map?.dispose();
        material?.dispose();
      }
      webgl.dispose();
    },
  };
}
