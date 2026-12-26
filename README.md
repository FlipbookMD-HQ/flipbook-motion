# Flipbook Motion

2D/3D animation and video export for Flipbook, driven by the timing of a music track.

**Status:** early development. It can create and check projects; preview and export come next.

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

## Develop

Needs Node 22 or newer.

```sh
npm install
npm run lint && npm run typecheck && npm test
npm run test:package   # builds, packs, installs in an empty folder and runs
```

The plan is in the `flipbook-plan` repo, starting at `stories/US-50`.
