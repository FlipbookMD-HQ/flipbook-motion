// Makes the starter's example track and its timing map. A stand-in until flipbook-score exists.
// Run: node scripts/make-starter-track.mjs
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const RATE = 48000;
const BPM = 120;
const BEATS = 16;
const spb = 60 / BPM;
const duration = BEATS * spb;
const total = Math.round(duration * RATE);
const hz = (pitch) => 440 * 2 ** ((pitch - 69) / 12);

const notes = [];
const add = (part, beat, beats, pitch, velocity) =>
  notes.push({ part, time: beat * spb, duration: beats * spb, pitch, velocity });
for (let beat = 0; beat < BEATS; beat++) add("kick", beat, 0.5, 36, 0.9);
for (const [bar, pitch] of [45, 41, 48, 43].entries()) {
  for (let i = 0; i < 4; i++) add("bass", bar * 4 + i + 0.5, 0.45, pitch, 0.7);
}
const melody = [69, 72, 76, 74, 72, 69, 67, 69, 72, 76, 79, 76, 74, 71, 67, 69];
for (const [i, pitch] of melody.entries()) add("lead", i, i % 4 === 3 ? 0.9 : 0.6, pitch, 0.6);
notes.sort((a, b) => a.time - b.time);

const voices = {
  kick: (t) => Math.sin(2 * Math.PI * (45 * t + (110 / 30) * (1 - Math.exp(-30 * t)))) * Math.exp(-9 * t),
  bass: (t, f) => [1, 2, 3].reduce((sum, n) => sum + Math.sin(2 * Math.PI * f * n * t) / n ** 2, 0) * 0.6,
  lead: (t, f) =>
    Math.sin(2 * Math.PI * f * t + 2 * Math.exp(-6 * t) * Math.sin(4 * Math.PI * f * t)) * Math.exp(-3 * t),
};
const level = { kick: 0.42, bass: 0.26, lead: 0.24 };
const parts = Object.fromEntries(Object.keys(voices).map((part) => [part, new Float64Array(total)]));
for (const { part, time, duration: length, pitch, velocity } of notes) {
  const start = Math.round(time * RATE);
  const count = Math.round(length * RATE);
  for (let i = 0; i < count && start + i < total; i++) {
    const fade = Math.min(1, i / 240, (count - i) / 960);
    parts[part][start + i] += voices[part](i / RATE, hz(pitch)) * velocity * level[part] * fade;
  }
}
const mix = Float64Array.from({ length: total }, (_, i) => parts.kick[i] + parts.bass[i] + parts.lead[i]);
const peak = mix.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
if (peak >= 1) throw new Error(`The mix is too loud: ${peak}`);

// Stereo, 48 kHz, 24-bit.
const data = Buffer.alloc(total * 6);
mix.forEach((v, i) => {
  const sample = Math.round(v * 0x7fffff);
  data.writeIntLE(sample, i * 6, 3);
  data.writeIntLE(sample, i * 6 + 3, 3);
});
const header = Buffer.alloc(44);
header.write("RIFF", 0);
header.writeUInt32LE(36 + data.length, 4);
header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(2, 22);
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 6, 28);
header.writeUInt16LE(6, 32);
header.writeUInt16LE(24, 34);
header.write("data", 36);
header.writeUInt32LE(data.length, 40);
const wav = Buffer.concat([header, data]);

const ENERGY_RATE = 60;
const energy = (samples) => {
  const step = RATE / ENERGY_RATE;
  const rms = Array.from({ length: duration * ENERGY_RATE }, (_, i) =>
    Math.sqrt(samples.subarray(i * step, (i + 1) * step).reduce((sum, v) => sum + v * v, 0) / step),
  );
  const max = Math.max(...rms);
  return rms.map((v) => Number((v / max).toFixed(3)));
};
const timing = {
  version: 1,
  duration,
  audio: { file: "track.wav", sampleRate: RATE, sha256: createHash("sha256").update(wav).digest("hex") },
  beats: Array.from({ length: BEATS }, (_, i) => ({
    index: i,
    time: i * spb,
    bar: Math.floor(i / 4),
    beat: i % 4,
  })),
  notes,
  energy: {
    rate: ENERGY_RATE,
    mix: energy(mix),
    parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, energy(v)])),
  },
};
writeFileSync(new URL("../starter/build/track.wav", import.meta.url), wav);
writeFileSync(new URL("../starter/build/beats.json", import.meta.url), `${JSON.stringify(timing)}\n`);
console.log(`track.wav: ${(wav.length / 1e6).toFixed(1)} MB, peak ${peak.toFixed(2)}, ${duration} s`);
