# Export speed and repeatability

Measured with `flipbook motion export` on an M1 Pro (Metal, Chromium 1255, ffmpeg with libx264), using [examples/proof](../examples/proof): a rigged robot, lights, moving boxes, text and a 15-second track. Each format has 450 frames.

| Run | Both formats | Target |
| --- | ------------ | ------ |
| 1   | 12.7 s       | 60 s   |
| 2   | 12.7 s       | 60 s   |
| 3   | 12.8 s       | 60 s   |

- **Repeatable:** the three exports are identical, byte for byte.
- **In sync:** the sound in the video starts at the same sample as the track. Each video is exactly 15 seconds long.

Heavier characters take longer to draw. A computer without a usable graphics card is much slower, and the export says so.

## What the first trial showed (US-56)

Drawing took about 0.3 seconds per video, and moving the frames from Chromium to ffmpeg took most of the rest.

- **Frames are sent as a `Blob`.** The same bytes as a plain array took 188 ms per frame instead of 18, and the whole export took 201 seconds.
- Drawing in parallel and the Mac's hardware encoder were not needed.
- If scenes become much heavier, converting to YUV on the GPU first would make the transfer about 2.5 times faster.

## Before a release that changes drawing or export

1. Export the proof twice and compare the files.
2. Check that there is no `SOFTWARE_RENDERING` warning on a Mac.
3. Record the time here.
4. Watch and listen to both videos.
