# Your first video

From an empty folder to a video with your own music, in a Flipbook deck. It takes about ten minutes.

## 1. Install

You need [Node.js](https://nodejs.org) 22 or newer and [ffmpeg](https://ffmpeg.org) (on a Mac: `brew install ffmpeg`).

```bash
npm install -g flipbook-md @flipbook-md/score @flipbook-md/motion
```

Export also uses its own copy of Chromium. If it is missing, `flipbook motion export` shows the command that installs it. Run that command once.

## 2. Create a project

```bash
flipbook motion new my-video
cd my-video
flipbook motion preview
```

Your browser opens a robot that jumps to an 8-second track. Press Space to play it. Keep the preview open and use a second terminal, in the same folder, for the next steps.

| File              | What you change there                   |
| ----------------- | --------------------------------------- |
| `track.score.yml` | The music                               |
| `main.scene.yml`  | What is on the screen, and how it moves |

## 3. Change the music

In `track.score.yml`, change `seed: 7` to another number. The melody changes and stays in the same scale. Then make the track again:

```bash
flipbook score check
flipbook score export
```

The preview loads the new track by itself. The scene follows the music by the names of its parts, such as `part: lead`. If you rename a part, change its name in the scene too.

## 4. Change the scene

In `main.scene.yml`, change the text `Hello, Motion` and save. The preview shows it at once.

```bash
flipbook motion check
```

`check` finds mistakes and says which line to fix.

## 5. Export

```bash
flipbook motion export --quality small
```

You get `build/main-9x16.mp4`, for phones, and `build/main-16x9.mp4`. Without `--quality small`, the files are larger and look a little better.

## 6. Put it in a deck

Make a folder for the deck and copy the video into its `assets` folder:

```bash
mkdir -p ../my-deck/assets
cp build/main-16x9.mp4 ../my-deck/assets/robot.mp4
cd ../my-deck
```

Save this as `talk.slide.md` in `my-deck`:

```markdown
# Made with math

---

![The robot follows the track](assets/robot.mp4)
```

```bash
flipbook show .                                                       # the clip plays without sound
flipbook export . --format video --preset youtube --duration 6 --audio # one video, with sound
```

- To fill the slide, put `<!-- layout: full-bleed -->` above the clip. It cuts off what does not fit, such as a title near the edge.
- A slide with a longer clip lasts as long as the clip, so the exported video can be longer than `--duration`.

## The 15-second example

[examples/proof](../examples/proof) is a longer scene with a track that gets faster, and [examples/deck](../examples/deck) is a deck that shows it. From a copy of this repo:

```bash
flipbook score export examples/proof
flipbook motion export examples/proof --quality small
mkdir -p examples/deck/assets
cp examples/proof/build/main-16x9.mp4 examples/deck/assets/robot.mp4
flipbook show examples/deck
```
