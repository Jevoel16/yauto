# Scene file format

A scene file is TOML. `examples/intro.toml` is a full one; this is the smallest useful one:

```toml
size = "landscape"
fps = 30
duration = 5

[[scenes]]

[[scenes.items]]
type = "text"
text = "Hello"
fade_in = 0.5
```

## Video

| Field | Meaning |
|---|---|
| `size` | A preset name, `"1920x1080"` or `[1920, 1080]`. Each side is an even number from 16 to 4096 |
| `fps` | Whole number, 1 to 120 |
| `duration` | Exact length of the video |
| `stretch` | `true` treats scene lengths as proportions and scales them to fill `duration`. Default `false` |
| `background` | One colour, or two for a top-to-bottom gradient: `["#0f241d", "#1b3b2f"]`. Default black |

Size presets: `landscape` (1920x1080), `landscape-720`, `landscape-4k`, `vertical` (1080x1920), `vertical-720`, `square` (1080x1080), `portrait` (1080x1350). `videogen presets` prints them.

## Values

- **Times** are seconds (`2.5`) or frames (`"75f"`).
- **Lengths** are pixels (`120`) or a share of the canvas (`"50%"`): of the width for across values, of the height for down values, `font_size` and `radius`.
- **Colours** are `"#rrggbb"`, or `"#rrggbbaa"` for see-through ones.
- **File paths** start from the scene file's folder.

## How the exact length works

A video can only be a whole number of frames long. videogen multiplies `duration` by `fps` and refuses a result that isn't whole, naming the two nearest lengths that work:

```
duration: 7.3 s is 175.2 frames at 24 fps, not a whole number. Nearest: 7.291667 s ("175f") or 7.333333 s ("176f")
```

The scenes must then add up to that count exactly:

```
total = all scene durations - all transition durations
```

A transition is an overlap. Both scenes are on screen while it runs, so its time is inside both scene durations but counts once in the total. Two 2 s scenes with a 0.5 s transition make a 3.5 s video. A scene can't be shorter than its transition in plus its transition out.

A scene without a `duration` takes whatever the others leave over. Several of them share it equally, and earlier ones get the odd frames.

After rendering, videogen reads the file back with `ffprobe` and fails if the frame count or duration is off.

### Changing the length

- `--duration 20` on any command replaces the length in the file. Scenes, transitions, item times, fades and moves all scale to fit.
- `stretch = true` does the same from inside the file. Scene durations are then only proportions, and every scene needs one.

## Scenes

Each `[[scenes]]` entry plays after the one before.

| Field | Meaning |
|---|---|
| `name` | Optional, shown in error messages |
| `duration` | Length, including its transitions. Leave it out to fill the rest |
| `background` | Replaces the video's background |
| `transition` | How this scene arrives: `{ type = "fade", duration = 0.5 }`. Not on the first scene |
| `voice` | A line read aloud, see Sound |
| `clip` | A video file behind the items, see Footage |

Transition types: `fade`, `black` (down to black and up again), `slide-left`, `slide-right`, `slide-up`, `slide-down`, `wipe-left`, `wipe-right`.

## Sound

Without `audio` or `voice` the video has no sound track. Both can be used together.

### Music or a recorded voice

```toml
[audio]
file = "song.mp3"   # anything FFmpeg can read
start = 12          # where in the file to begin, default 0
loop = true         # start again when it runs out, default true
volume = 0.8        # 0 to 4, default 1
fade_in = 0.5
fade_out = 2
duck = 0.25         # volume left while a voice-over speaks, 0 to 1
```

The file is trimmed or looped to the exact length of the video. A loop starts again from `start`. With `loop = false` the rest is silent, which suits a recorded voice. Set `duck = 1` to keep the music at full volume under speech.

### Voice-over

```toml
[[scenes]]
duration = 5

[scenes.voice]
text = "Text to read aloud."
name = "Zira"       # part of a name from `videogen voices`, default the first one
rate = 0            # -10 (slow) to 10 (fast)
start = 0.5         # scene seconds, default 0
volume = 1
```

The speech is made on your PC with the voices built into Windows. `videogen check` prints how long each line is. Speech that doesn't fit its scene is an error with both lengths, and so is a line that starts before the previous one has finished. Speech keeps its speed when a video is stretched.

## Footage

```toml
[[scenes]]
duration = 5

[scenes.clip]
file = "beach.mp4"  # anything FFmpeg can read
start = 2           # part of the file to use, default all of it
end = 6
short = "loop"      # or "freeze" (default)
fit = "cover"       # or "contain"
volume = 0.5        # keeps the clip's own sound, default 0 (muted)
```

The clip is resampled to the video's `fps` and fills the scene's exact frame count. A longer clip is cut. A shorter one starts again (`loop`) or holds its last frame (`freeze`), and its sound loops or goes silent to match.

`cover` fills the canvas and cuts off what sticks out. `contain` shows the whole picture with the scene's `background` around it. Items are drawn on top, so a clip can have titles and sprites over it. Stretching a video changes how long the clip is shown, not its speed.

Clips made by an AI video service work the same way once they're saved to disk. [footage-services.md](footage-services.md) compares a few.

## Items

Each `[[scenes.items]]` is drawn on top of the ones before it. Times count from the start of the scene.

| Field | Meaning |
|---|---|
| `type` | `text`, `rect`, `circle`, `image` or `sprite` |
| `at` | Position, `[across, down]`. Default the centre of the canvas |
| `anchor` | Which point of the item sits on `at`: `center` (default), `top-left`, `top`, `top-right`, `left`, `right`, `bottom-left`, `bottom`, `bottom-right` |
| `start`, `end` | When it's on screen. Default the whole scene |
| `fade_in`, `fade_out` | Fade lengths |
| `opacity` | 0 to 1 |
| `scale` | One number, or `[across, down]`. Grows from the anchor |
| `rotate` | Degrees, clockwise, around the anchor |
| `moves` | Changes over time, see below |

| Type | Its own fields |
|---|---|
| `text` | `text`, `font_size` (default `"8%"`), `colour`, `font`, `align` (`left`, `center`, `right`) for several lines, `wrap` (width to break lines at) |
| `rect` | `size = [width, height]`, `colour`, `radius` for round corners |
| `circle` | `radius`, `colour` |
| `image` | `file` (PNG), `width`. The height follows the image |
| `sprite` | See Pixel art below |

`font` is `"sans"` (Montserrat, the default), `"pixel"` (Silkscreen) or the path of a `.ttf` or `.otf` file, such as `"C:/Windows/Fonts/segoeuib.ttf"`.

### Moves

```toml
moves = [
  { start = 0.5, end = 1.2, ease = "back", to = { scale = 1 } },
  { start = 2, end = 3, to = { at = ["80%", "50%"], rotate = 90 } },
]
```

A move goes from wherever the item is to the values in `to`: `at`, `scale`, `rotate`, `opacity`. The item's own fields are where it begins. Moves run in order and can't overlap; put everything that changes at once in one `to`.

`ease` is `in-out` (default), `linear`, `in`, `out` or `back` (goes a little too far, then settles).

### Pixel art

A `sprite` item plays a spritegen spec or a PNG sheet. Every pixel becomes a square block, and positions are rounded to whole pixels, so it stays sharp.

| Field | Meaning |
|---|---|
| `file` | A spritegen `.toml` or a `.png`. spritegen itself doesn't have to be installed |
| `pixel` | Canvas pixels per sprite pixel, a whole number. Default 8 |
| `frame_size` | `[width, height]` of one frame, for a PNG sheet. Frames are read left to right, then down |
| `frames` | Which frames to play, counted from 1: `[1, 2, 1, 3]`. Default all |
| `fps` | Animation speed. Default the spec's `fps`, or 8 |
| `flip` | `true` mirrors it left to right |
| `tile` | `[across, down]` repeats it, for floors and backgrounds |

`rotate` and `scale` aren't allowed on sprites or on text with `font = "pixel"`, because they would blur them. Pixel text is drawn in steps of 8, so `font_size` is rounded to the nearest multiple of 8.

Use the same `pixel` for everything in a scene, or the art looks like it comes from two different games. The animation speed doesn't change when a video is stretched.
