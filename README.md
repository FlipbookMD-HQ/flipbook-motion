# Flipbook Motion

2D/3D animation and video export for Flipbook, driven by the timing of a music track.

**Status:** early development. It can create and check projects, and draw 2D and 3D scenes, with rigged characters, that follow a track. You can preview them with sound and export finished vertical and horizontal videos.

## Use

Motion runs through the `flipbook` command:

```sh
npm install -g flipbook-md @flipbook-md/score @flipbook-md/motion
flipbook motion new my-video
flipbook motion check my-video
```

[Your first video](docs/first-video.md) goes from an empty folder to a video with your own music in a deck.

A project is a folder of plain files:

| File               | What it is                                        |
| ------------------ | ------------------------------------------------- |
| `project.yml`      | Title and list of scenes                          |
| `track.score.yml`  | The music, for `flipbook score export`            |
| `main.scene.yml`   | Objects, animations and framing for 9:16 and 16:9 |
| `build/beats.json` | Beats, notes and energy of the track              |
| `build/track.wav`  | The track                                         |

Scene files are data. They cannot run code or read files outside the project.

## Preview

```bash
flipbook motion preview                  # the project in this folder
flipbook motion preview --format 9x16    # only the vertical format
```

The scene opens in your browser with its track. Press Play or Space, drag the slider, or use the left and right arrows to move one frame. Saved changes appear by themselves. If a file has a mistake, the last good picture stays and the message says what to fix.

The picture follows the sound. On a slow computer the preview skips frames, but the exported video has all of them.

The preview runs only on your computer, and its address holds a secret that is new each time. Use `--port` to choose a port and `--no-open` to only print the address.

## Export

```bash
flipbook motion export                       # both videos, in build/
flipbook motion export --format 9x16         # only the vertical one
flipbook motion export --quality small       # a smaller file, for a deck or a message
```

You get `main-9x16.mp4` (1080×1920) and `main-16x9.mp4` (1920×1080): H.264 video with the track as AAC sound, ready to publish. A scene without a track gives a silent video. `--fps` changes the frames per second, and `--output` the folder.

- Export needs ffmpeg and Chromium. If one is missing, the message has the command that installs it.
- Every frame is drawn, also on a slow computer. The same project gives the same video each time on the same computer and version.
- A video appears only when it is finished. If you cancel with Ctrl+C or something fails, the earlier videos stay as they were.
- A Flipbook deck accepts videos up to 64 MB. The export warns you about larger ones.

## Scenes

2D nodes are drawn in the order of the list, so later ones are on top. 3D nodes are always behind them.

- **3D:** positions and sizes are in meters. Y points up, and the camera of each format looks from `position` to `lookAt`.
- **Position in 2D:** from -1 to 1 across the frame, in both formats. `[0, 1]` is the middle of the top edge.
- **Size in 2D:** one unit is half of the frame's shorter side, so a circle of `[1, 1]` fills half of it in both formats. `textSize` and positions inside a group use this unit too.
- **Rotation:** degrees around x, y and z. In 2D, `[0, 0, 90]` is a quarter turn to the left.
- **Groups** move, turn, scale and fade the nodes that name them as `parent`.

- **Lights** are `ambient`, `directional` or `point`. A scene without one gets a simple default light.

### Framing

One scene makes both videos. `framing` holds what is different in each:

```yaml
framing:
  "9x16":
    camera: { position: [0, 1.5, 6.5], lookAt: [0, 1, 0], fov: 40 }
    nodes:
      title: { position: [0, 0.74] }
  "16x9":
    camera: { position: [0, 1.6, 6.2], lookAt: [0, 1.15, 0], fov: 36 }
    nodes:
      title: { position: [0, 0.84], scale: 0.8 }
```

- **Camera:** `fov` is the angle from top to bottom, in degrees. If only one format has a camera, the other uses it too. In 9:16 the view then widens, so the middle of the picture is not cut off.
- **Nodes:** change a node's `position`, `scale` or `visible` in one format. `scale` multiplies the node's own scale, so its animations keep working. To move a node whose position is animated, put it in a group and move the group.

`check` warns when a format uses a default. Text and objects may go outside the frame, because some scenes do that on purpose.

### Characters

A character is one `.glb` file (glTF 2.0) up to 100 MB, with a skeleton and at least one animation. Export it without compression and with everything inside the file. Models come in very different sizes, so you may need `scale`.

```yaml
nodes:
  - { id: robot, type: character, space: 3d, src: assets/robot.glb, scale: 0.42, idle: Idle }
animations:
  - { target: robot, clip: Jump, on: beat, every: 4 }
  - { target: robot, clip: Wave, on: note, part: bell }
```

`clip` plays one of the file's animations from its start on each beat or note. The newest one wins, after a short blend. `idle` is optional: it repeats while nothing else plays. Without it, the character keeps its last pose. A wrong name makes `check` list the names in the file.

### Animations

An animation changes one value of one node:

| Source       | What happens                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------- |
| `on: beat`   | Goes from `from` to `to` in `length` seconds on each beat, or on every fourth with `every: 4` |
| `on: note`   | The same on each note, or only on the notes of one `part`                                     |
| `on: energy` | Follows how strong the sound is: `from` is silence and `to` is the loudest moment             |
| `keys`       | Moves between values at fixed times, with or without a track                                  |

Beats and notes start on the nearest frame, so even a very short one is seen. Before its first event, an animation rests at `to`. Only one animation can change each value; to combine two, put the node in a group and animate both.

[examples/proof](examples/proof) is a 15-second scene with a robot, in which almost every movement comes from its track. [examples/deck](examples/deck) shows it in a slide.

## In a web page

`@flipbook-md/motion/browser` has what an editor needs, with Three.js inside. It reads no files itself:

```js
import { createStage, parseScene } from "@flipbook-md/motion/browser";

const stage = await createStage(canvas, { format: "9x16", fileUrl: (src) => `/files/${src}` });
const { problems } = await stage.load(scene, timing); // `timing` is the content of beats.json, or null
stage.draw(1.5); // any moment, in seconds
stage.pick(0.5, 0.5); // the nodes in the middle, the front one first
stage.dispose();
```

`load` can be called again after every change: files that stay the same are not loaded again. It draws the same picture as an export. The page's rules must allow `blob:` in `img-src` and `connect-src`, and `data:` in `font-src`.

## Develop

Needs Node 22 or newer.

```sh
npm install
npx playwright install chromium   # once, for the drawing tests; the export tests also need ffmpeg
npm run lint && npm run typecheck && npm test
npm run test:package   # builds, packs, installs in an empty folder and runs
npm run cli -- preview examples/proof   # any command, from this repo; build first, and export the track
```

The plan is in the `flipbook-plan` repo, starting at `stories/US-50`.

## License

[MIT](LICENSE). Work by others that is included here: [THIRD-PARTY.md](THIRD-PARTY.md) and [starter/ASSETS.md](starter/ASSETS.md).
