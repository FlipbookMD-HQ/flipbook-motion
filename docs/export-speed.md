# Can Three.js export fast enough?

**Yes.** The 15-second proof takes about 14 seconds to export in both formats. The target was 60.

Measured on an M1 Pro with Metal, Chromium 1255 and ffmpeg (libx264, medium, CRF 18), using [examples/proof](../examples/proof): a rigged robot, lights, moving boxes and text. Each format has 450 frames. Times are in seconds.

| Run | Format | Draw | Read pixels | Wait for transfer | Encoder busy | Total | Both formats |
| --- | ------ | ---- | ----------- | ----------------- | ------------ | ----- | ------------ |
| 1   | 9x16   | 0.3  | 2.6         | 3.5               | 1.7          | 7.2   |              |
| 1   | 16x9   | 0.3  | 2.4         | 3.4               | 1.5          | 6.8   | **14.0**     |
| 2   | 9x16   | 0.3  | 2.6         | 3.6               | 1.7          | 7.2   |              |
| 2   | 16x9   | 0.3  | 2.4         | 3.5               | 1.5          | 6.9   | **14.1**     |
| 3   | 9x16   | 0.3  | 2.6         | 3.7               | 1.8          | 7.4   |              |
| 3   | 16x9   | 0.3  | 2.6         | 3.8               | 1.7          | 7.4   | **14.8**     |

The steps overlap, so the columns do not add up to the total. The GPU can finish drawing during "Read pixels", so read those two columns together.

## What this means for the exporter (US-59)

- Draw in Chromium with `--use-angle=metal`, then send raw frames to ffmpeg.
- **Send each frame as a `Blob`.** Sending the same bytes as a plain array took 188 ms per frame instead of 18, and the whole export took 201 seconds.
- Drawing in parallel and the Mac's hardware encoder are not needed.
- If scenes become much heavier, converting to YUV on the GPU first would make the transfer about 2.5 times faster.

The trial has no sound, and heavier characters will take longer to draw.

Run it again with `node scripts/export-trial.mjs examples/proof`.
