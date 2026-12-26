import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import path from "node:path";
import { FieldReader, type Fields, isVector } from "./fields.js";
import { readText, relativeTo, resolveInside } from "./files.js";
import { MotionError } from "./issues.js";

/** `beats.json`, written by flipbook-score. Times are seconds from the first audio sample. */
export interface TimingMap {
  version: 1;
  duration: number;
  audio: { file: string; sampleRate: number; sha256: string };
  beats: { index: number; time: number; bar: number; beat: number }[];
  notes: { part: string; time: number; duration: number; pitch: number; velocity: number }[];
  /** Values from 0 to 1, `rate` times a second. */
  energy: { rate: number; mix: number[]; parts: Record<string, number[]> };
}

const MAX_TIMING_BYTES = 50 * 1024 * 1024;
const isObject = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const isSorted = (items: { time: number }[]) =>
  items.every((item, i) => !i || items[i - 1]!.time <= item.time);
const isEnergy = (value: unknown): value is number[] =>
  Array.isArray(value) && isVector(value, value.length) && value.every((n) => n >= 0 && n <= 1);

/** Checks only what Motion uses, so newer versions of Score can add fields. */
function isTimingMap(value: unknown): value is TimingMap {
  if (!isObject(value)) return false;
  const { audio, beats, notes, energy } = value;
  return (
    isTime(value.duration) &&
    value.duration > 0 &&
    isObject(audio) &&
    typeof audio.file === "string" &&
    typeof audio.sha256 === "string" &&
    isTime(audio.sampleRate) &&
    Array.isArray(beats) &&
    beats.every((b) => isObject(b) && [b.index, b.time, b.bar, b.beat].every(isTime)) &&
    isSorted(beats) &&
    Array.isArray(notes) &&
    notes.every(
      (n) =>
        isObject(n) && typeof n.part === "string" && [n.time, n.duration, n.pitch, n.velocity].every(isTime),
    ) &&
    isSorted(notes) &&
    isObject(energy) &&
    isTime(energy.rate) &&
    energy.rate > 0 &&
    isEnergy(energy.mix) &&
    isObject(energy.parts) &&
    Object.values(energy.parts).every(isEnergy)
  );
}

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Reads a timing map and finds the audio beside it, which must be the one it was made for. */
export async function readTiming(
  root: string,
  absolute: string,
): Promise<{ timing: TimingMap; audio: string }> {
  const file = relativeTo(root, absolute);
  const reader = new FieldReader("TIMING_MISMATCH", file);
  const again = "Export the track again with: flipbook score export.";
  const damaged = () => {
    reader.add([], "The timing map is damaged or incomplete.", again);
    return new MotionError(reader.issues);
  };
  let data: unknown;
  try {
    data = JSON.parse(await readText(absolute, damaged, MAX_TIMING_BYTES));
  } catch (error) {
    if (error instanceof SyntaxError) throw damaged();
    throw error;
  }
  if (isObject(data) && !reader.version(data)) throw new MotionError(reader.issues);
  if (reader.issues.length || !isTimingMap(data)) {
    reader.issues.length = 0;
    throw damaged();
  }
  const audio = await resolveInside(
    root,
    path.join(path.dirname(file), data.audio.file),
    reader,
    ["audio", "file"],
    { code: "TIMING_MISMATCH", hint: again },
  );
  if (audio && (await sha256(audio)) !== data.audio.sha256.toLowerCase()) {
    reader.add(["audio", "sha256"], "The audio has changed since this timing map was made.", again);
  }
  if (!audio || reader.issues.length) throw new MotionError(reader.issues);
  return { timing: data, audio };
}
