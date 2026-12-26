# Flipbook Motion

2D/3D animation and video export for Flipbook, driven by the timing of a music track.

**Status:** early development. It can create and check projects, and draw 2D scenes that follow a track. 3D characters, preview and video export come next.

## Use

Motion runs through the `flipbook` command:

```sh
flipbook motion new my-video
flipbook motion check my-video
```

A project is a folder of plain files:

| File               | What it is                                        |
| ------------------ | ------------------------------------------------- |
| `project.yml`      | Title and list of scenes                          |
| `main.scene.yml`   | Objects, animations and framing for 9:16 and 16:9 |
| `build/beats.json` | Beats, notes and energy of the track              |
| `build/track.wav`  | The track                                         |

Scene files are data. They cannot run code or read files outside the project.

## Scenes

Nodes are drawn in the order of the list, so later ones are on top.

- **Position:** from -1 to 1 across the frame, in both formats. `[0, 1]` is the middle of the top edge.
- **Size:** one unit is half of the frame's shorter side, so a circle of `[1, 1]` fills half of it in both formats. `textSize` and positions inside a group use this unit too.
- **Rotation:** degrees around x, y and z. In 2D, `[0, 0, 90]` is a quarter turn to the left.
- **Groups** move, turn, scale and fade the nodes that name them as `parent`.

An animation changes one value of one node:

| Source       | What happens                                                                                  |
| ------------ | --------------------------------------------------------------------------------------------- |
| `on: beat`   | Goes from `from` to `to` in `length` seconds on each beat, or on every fourth with `every: 4` |
| `on: note`   | The same on each note, or only on the notes of one `part`                                     |
| `on: energy` | Follows how strong the sound is: `from` is silence and `to` is the loudest moment             |
| `keys`       | Moves between values at fixed times, with or without a track                                  |

Beats and notes start on the nearest frame, so even a very short one is seen. Before its first event, an animation rests at `to`. Only one animation can change each value; to combine two, put the node in a group and animate both.

[examples/proof](examples/proof) is a 15-second scene in which almost every movement comes from its track.

## Develop

Needs Node 22 or newer.

```sh
npm install
npx playwright install chromium   # once, for the drawing tests
npm run lint && npm run typecheck && npm test
npm run test:package   # builds, packs, installs in an empty folder and runs
npm run demo -- examples/proof   # a page that plays a project; export its track first
```

The plan is in the `flipbook-plan` repo, starting at `stories/US-50`.
