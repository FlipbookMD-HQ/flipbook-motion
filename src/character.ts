import { quote } from "./fields.js";

/** The parts of a glTF file that the checks read. */
interface Gltf {
  asset?: { version?: unknown };
  extensionsUsed?: string[];
  extensionsRequired?: string[];
  buffers?: { uri?: string; byteLength: number }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number }[];
  accessors?: { bufferView?: number; byteOffset?: number; count: number }[];
  images?: { uri?: string; bufferView?: number }[];
  nodes?: { skin?: number }[];
  skins?: unknown[];
  animations?: { name?: string }[];
}

const JSON_CHUNK = 0x4e4f534a;
const BINARY_CHUNK = 0x004e4942;
const COMPRESSION: Record<string, string> = {
  KHR_draco_mesh_compression: "Draco mesh compression",
  EXT_meshopt_compression: "Meshopt compression",
  KHR_meshopt_compression: "Meshopt compression",
  KHR_texture_basisu: "compressed KTX2 textures",
};
/** Extensions that Three.js can read without a separate decoder. */
const SUPPORTED =
  /^(KHR_(materials_\w+|mesh_quantization|texture_transform|lights_punctual)|EXT_texture_webp)$/;

export type CharacterFile = { clips: string[] } | { problem: string; hint: string };

const EXPORT_AGAIN = "Export it again as a single .glb file.";
const damaged = (detail: string) => ({ problem: `is damaged: ${detail}`, hint: EXPORT_AGAIN });

/** Checks that a .glb file is whole, needs no other file, and has a skeleton with movements. */
export function readCharacter(file: Buffer): CharacterFile {
  if (file.length < 20 || file.toString("latin1", 0, 4) !== "glTF") return damaged("it is not a .glb file.");
  if (file.readUInt32LE(4) !== 2) {
    return { problem: "uses an old version of glTF.", hint: "Export it again as glTF 2.0 (.glb)." };
  }
  const length = file.readUInt32LE(8);
  if (length > file.length) return damaged("its end is missing.");
  let text: string | undefined;
  let binary = 0;
  for (let at = 12; at + 8 <= length;) {
    const [size, type] = [file.readUInt32LE(at), file.readUInt32LE(at + 4)];
    if (at + 8 + size > length) return damaged("a part of it is cut off.");
    if (type === JSON_CHUNK) text ??= file.toString("utf8", at + 8, at + 8 + size);
    if (type === BINARY_CHUNK) binary ||= size;
    at += 8 + size;
  }
  try {
    return inspect(JSON.parse(text ?? "") as Gltf, binary);
  } catch {
    // Not JSON, or JSON with a different shape than glTF.
    return damaged("its description cannot be read.");
  }
}

function inspect(gltf: Gltf, binary: number): CharacterFile {
  if (!gltf.asset) return damaged("its description cannot be read.");
  const compressed = (gltf.extensionsUsed ?? []).find((name) => Object.hasOwn(COMPRESSION, name));
  if (compressed) {
    return {
      problem: `uses ${COMPRESSION[compressed]}, which is not supported.`,
      hint: "Export it again with compression turned off.",
    };
  }
  const unknown = (gltf.extensionsRequired ?? []).find((name) => !SUPPORTED.test(name));
  if (unknown) {
    return {
      problem: `needs ${quote(unknown)}, which is not supported.`,
      hint: "Export it without this feature.",
    };
  }
  const { buffers = [], bufferViews = [], accessors = [], images = [] } = gltf;
  const outside = [...buffers, ...images].find(({ uri }) => uri !== undefined && !/^data:/i.test(uri));
  if (outside) {
    return {
      problem: `needs another file, ${quote(outside.uri)}.`,
      hint: "Export it with everything in one .glb file.",
    };
  }

  if (buffers.some((buffer) => buffer.uri === undefined && buffer.byteLength > binary)) {
    return damaged("some of its data is missing.");
  }
  const viewFits = bufferViews.every(
    (view) => (view.byteOffset ?? 0) + view.byteLength <= (buffers[view.buffer]?.byteLength ?? -1),
  );
  // Every item takes at least one byte, so this catches links to data that cannot be there.
  const accessorFits = accessors.every(
    ({ bufferView, byteOffset = 0, count }) =>
      bufferView === undefined || byteOffset + count <= (bufferViews[bufferView]?.byteLength ?? -1),
  );
  const imageFits = images.every(({ bufferView }) => bufferView === undefined || bufferViews[bufferView]);
  if (!viewFits || !accessorFits || !imageFits) return damaged("some of its data is missing.");

  if (!gltf.skins?.length || !gltf.nodes?.some((node) => node.skin !== undefined)) {
    return { problem: "has no skeleton.", hint: "Export the model together with its armature (rig)." };
  }
  if (!gltf.animations?.length) {
    return { problem: "has no movements.", hint: "Export the model together with its animations." };
  }
  // The same fallback as the Three.js loader.
  return { clips: gltf.animations.map(({ name }, i) => name || `animation_${i}`) };
}
