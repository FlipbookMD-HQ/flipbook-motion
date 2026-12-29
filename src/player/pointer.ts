import {
  Box3,
  Light,
  Matrix4,
  Mesh,
  type Object3D,
  Plane,
  Raycaster,
  SkinnedMesh,
  Vector2,
  Vector3,
} from "three";
import type { SceneNode } from "../scene.js";
import type { View } from "./renderer.js";

type Point = [number, number];

export interface Bounds {
  /** Top left, top right, bottom right and bottom left of the node. */
  corners: Point[];
  /** Whether no part of it is inside the frame. */
  outside: boolean;
}

const cameraOf = (view: View, { space }: SceneNode) => (space === "2d" ? view.flatCamera : view.deepCamera);

/** Three.js counts from the middle to the edges, and upwards. */
function rayTo(view: View, node: Pick<SceneNode, "space">, [x, y]: Point): Raycaster {
  const caster = new Raycaster();
  caster.setFromCamera(new Vector2(x * 2 - 1, 1 - y * 2), cameraOf(view, node as SceneNode));
  return caster;
}

export function pick(view: View, x: number, y: number): string[] {
  const found: string[] = [];
  const at = (stage: Object3D, space: SceneNode["space"]) => {
    const hits = rayTo(view, { space }, [x, y]).intersectObject(stage);
    // Everything in 2D has the same distance. There, a later node is in front.
    if (space === "2d") {
      hits.sort((a, b) => view.owners.get(b.object)!.order - view.owners.get(a.object)!.order);
    }
    for (const { object } of hits) {
      const owner = view.owners.get(object);
      if (owner && owner.seen > 0 && !found.includes(owner.node.id)) found.push(owner.node.id);
    }
  };
  for (const { character } of view.drawn.values()) {
    character?.object.traverse((part) => {
      if (!(part instanceof SkinnedMesh)) return;
      // They belong to an earlier pose.
      part.boundingSphere = null;
      part.boundingBox = null;
    });
  }
  // 2D is always drawn over 3D.
  at(view.flat, "2d");
  at(view.deep, "3d");
  return found;
}

const cornersOf = ({ min, max }: Box3): Vector3[] =>
  [min.z, max.z].flatMap((z) => [
    new Vector3(min.x, max.y, z),
    new Vector3(max.x, max.y, z),
    new Vector3(max.x, min.y, z),
    new Vector3(min.x, min.y, z),
  ]);

/** The box around everything in an object, measured in that object's own directions. */
function boxOf(root: Object3D): Box3 {
  const box = new Box3();
  const toRoot = root.matrixWorld.clone().invert();
  root.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    let own: Box3 | null;
    if (part instanceof SkinnedMesh) {
      part.computeBoundingBox();
      own = part.boundingBox;
    } else {
      part.geometry.computeBoundingBox();
      own = part.geometry.boundingBox;
    }
    if (!own || own.isEmpty()) return;
    const matrix = new Matrix4().multiplyMatrices(toRoot, part.matrixWorld);
    for (const corner of cornersOf(own)) box.expandByPoint(corner.applyMatrix4(matrix));
  });
  return box;
}

/** Whether a four-sided shape is completely beside the frame, which goes from 0 to 1. */
function isOutside(corners: Point[]): boolean {
  const frame: Point[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  // Two shapes without hollows are apart when a line along one of their sides separates them.
  const sides = corners.map(([x, y], i): Point => {
    const [nextX, nextY] = corners[(i + 1) % corners.length]!;
    return [y - nextY, nextX - x];
  });
  return [[1, 0] as Point, [0, 1] as Point, ...sides].some(([x, y]) => {
    // A shape without width, such as a light, has sides without a direction.
    if (!x && !y) return false;
    const along = (points: Point[]) => points.map((point) => point[0] * x + point[1] * y);
    const [own, other] = [along(corners), along(frame)];
    return Math.max(...own) <= Math.min(...other) || Math.min(...own) >= Math.max(...other);
  });
}

export function boundsOf(view: View, id: string): Bounds | null {
  const item = view.drawn.get(id);
  if (!item) return null;
  const { node, object } = item;
  const camera = cameraOf(view, node);
  const onScreen = (point: Vector3): Point => {
    const { x, y } = point.project(camera);
    return [(x + 1) / 2, (1 - y) / 2];
  };
  // Nothing can be measured in a group with a scale of 0, so use its middle.
  const flattened = object.matrixWorld.determinant() === 0;
  let points: Vector3[];
  if (object instanceof Light || flattened) {
    if (node.kind === "ambient") return null;
    points = Array.from({ length: 4 }, () => new Vector3().setFromMatrixPosition(object.matrixWorld));
  } else {
    const box = boxOf(object);
    if (box.isEmpty()) return null;
    points = cornersOf(box).map((corner) => corner.applyMatrix4(object.matrixWorld));
  }
  if (node.space === "2d") {
    const corners = points.slice(0, 4).map(onScreen);
    return { corners, outside: isOutside(corners) };
  }
  const { near } = view.deepCamera;
  const inFront = points.filter((point) => point.clone().applyMatrix4(camera.matrixWorldInverse).z < -near);
  if (!inFront.length) return { corners: [], outside: true };
  const seen = inFront.map(onScreen);
  const [xs, ys] = [seen.map(([x]) => x), seen.map(([, y]) => y)];
  const [left, right] = [Math.min(...xs), Math.max(...xs)];
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  const corners: Point[] = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
  return { corners, outside: isOutside(corners) };
}

export function drag(
  view: View,
  id: string,
  position: number[],
  to: Point,
  along?: "x" | "y" | "z",
): number[] {
  const { node, object } = view.drawn.get(id)!;
  const parent = object.parent!.matrixWorld;
  // Nothing moves inside a group with a scale of 0.
  if (parent.determinant() === 0) return position;
  const { ray } = rayTo(view, node, to);
  const origin = new Vector3().setFromMatrixPosition(object.matrixWorld);
  const target = new Vector3();
  if (along) {
    const axis = new Vector3().setFromMatrixColumn(parent, "xyz".indexOf(along)).normalize();
    // The point of the axis that is nearest to the line from the eye through the pointer.
    const between = origin.clone().sub(ray.origin);
    const slant = axis.dot(ray.direction);
    const spread = 1 - slant * slant;
    // The axis points straight at the eye, so the pointer says nothing about it.
    if (spread < 1e-6) return position;
    const distance = (slant * ray.direction.dot(between) - axis.dot(between)) / spread;
    target.copy(origin).addScaledVector(axis, distance);
  } else {
    const facing = cameraOf(view, node).getWorldDirection(new Vector3());
    const plane = new Plane().setFromNormalAndCoplanarPoint(facing, origin);
    if (!ray.intersectPlane(plane, target)) return position;
  }
  target.applyMatrix4(parent.clone().invert());
  if (node.space === "2d" && !node.parent) target.set(target.x / view.right, target.y / view.top, 0);
  const moved = target.toArray().slice(0, position.length);
  // The other values stay exactly the same, without rounding.
  return along ? position.map((value, i) => ("xyz"[i] === along ? moved[i]! : value)) : moved;
}
