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
| `camera` | Moves the view over the items, see Camera |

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
text = "Somebody coughed. Everybody went home."
mood = "sad"
name = "second"     # who reads it, default "main"
start = 0.5         # scene seconds, default 0
volume = 1
```

Then make the lines once, before rendering:

```bash
videogen narrate scene.toml
```

They are saved in a `voices` folder next to the scene file, so `check` and `render` work offline. Changing a line's words, mood or voice makes a new one and leaves the rest alone.

`videogen check` prints how long each line is. Speech that doesn't fit its scene is an error with both lengths, and so is a line that starts before the previous one has finished. Speech keeps its speed when a video is stretched.

**Moods:** `calm`, `excited`, `playful`, `warm`, `sad`, `spooky`, `tense`, `amazed`, `quiet`. A mood sets the delivery, the pace and the loudness: a sad line stays softer than an excited one in the finished video. Gemini and VoxCPM2 act the mood. Kokoro only changes its speed.

**Voices:** `main`, `second` and `warm`. Each service has its own person for each.

| | `main` | `second` | `warm` |
|---|---|---|---|
| Gemini | Puck | Fenrir | Aoede |
| Kokoro | Fenrir | Michael | Heart |
| VoxCPM2 | young man | deeper man | young woman |

### Who reads

An optional `[narrator]` table applies to the whole video:

```toml
[narrator]
language = "taglish"   # or "english", the default
service = "auto"       # the default, see below
style = "storyteller for a superhero cartoon"   # added to every mood
```

With `auto`, `narrate` tries the services in this order and stops at the first one that can read **every** line, so a video never changes narrator halfway:

| | English | Taglish | Needs |
|---|---|---|---|
| 1 | Gemini | Gemini | A free Google key and internet |
| 2 | Kokoro | | `scripts/setup-kokoro.ps1`, about 500 MB |
| 3 | VoxCPM2 | VoxCPM2 | `scripts/setup-voxcpm2.ps1`, about 3.6 GB, and a graphics card with 5 GB free |

Lines that Gemini finished before running out are kept. Run `narrate` again after its limit resets and it makes only the rest.

Set `service` to `gemini`, `kokoro`, `voxcpm2` or `windows` to use only that one. Then `name` can also be one of its own voices: any Gemini voice, an English Kokoro voice such as `Michael` or `af_bella`, or a VoxCPM2 guide.

**Gemini.** Create a key at https://aistudio.google.com/apikey and save it as the Windows user variable `GEMINI_API_KEY`, never in a scene file. `narrate` sends the text and moods to Google. Up to 10 lines share one request. videogen cuts the recording at its pauses, checks English lines with Windows' offline speech recogniser, and asks again for any line it can't cut out safely. On 2026-12-23 the free limit was 3 requests a minute and 10 a day for each of two models, and `narrate` uses the second model when the first runs out.

Google decides whether a key is free: it is while its project has no billing account linked, which the "Billing Tier" column at https://aistudio.google.com/projects shows. A free project that reaches its limit gets an error, not a bill. On the free tier, the text can be used to improve Google's products.

**Kokoro** runs on the processor, offline and without limits. `rate` (-10 to 10) fine-tunes its speed.

**VoxCPM2** runs on the graphics card, offline and without limits, and speaks 30 languages, Tagalog included. It copies a guide clip in `%USERPROFILE%\.videogen\voxcpm2\voices`, and makes three takes of each line to keep the one that fits the mood best. To use your own voice, save 15 to 30 seconds of calm speech there as `me.wav` and set `service = "voxcpm2"` and `name = "me"`. Only use a voice whose owner agreed.

**Windows** voices need no setup and no `narrate`, but sound flat and have no moods. `name` is part of a name from `videogen voices`.

`VIDEOGEN_KOKORO` and `VIDEOGEN_VOXCPM2` point to those folders if they're installed somewhere else.

**Your own recording** goes in `file`, instead of `name` and `mood`:

```toml
[scenes.voice]
text = "Text I read aloud."
file = "recordings/line-01.m4a"
```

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

## Camera

```toml
[scenes.camera]
scale = 1.2                                    # zoom, default 1
moves = [{ start = 0, end = 4, to = { scale = 1, at = ["55%", "50%"], rotate = 3 } }]
```

`at` is the point in the middle of the view. Moves work as they do on items. The camera affects items only: the background and clips stay still.

`depth` on an item sets how much the camera affects it. `1` is the default, `0` pins it to the screen, and values in between look further away. Pixel art needs `depth = 0` when the camera zooms or turns.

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
| `copies` | Draws it many times, see Copies |
| `glow`, `shadow`, `blur` | Soft edges, see Glow, shadow and blur |
| `depth` | How much the camera affects it, see Camera |

| Type | Its own fields |
|---|---|
| `text` | `text`, `font_size` (default `"8%"`), `colour`, `font`, `align` (`left`, `center`, `right`) for several lines, `wrap` (width to break lines at), `typing`, `cursor`, `count` (see Typing and counting) |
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

A move goes from wherever the item is to the values in `to`: `at`, `scale`, `rotate`, `opacity`. The item's own fields are where it begins. Two moves can run at the same time as long as they change different things, such as one for the position and one for the size.

The position can also follow a line or a circle. Use one of these in `to` instead of `at`:

- `path = [["30%", "20%"], ["60%", "70%"], ["90%", "50%"]]` follows a smooth curve through the points at an even speed.
- `orbit = { around = ["50%", "50%"], turns = 0.5 }` goes around a point. One turn is a full circle, and a negative number goes anticlockwise.

`repeat = 4` plays a move four times between its start and end. With `yoyo = true` it goes there and back each time.

`ease` is `in-out` (default), `linear`, `in`, `out` or `back` (goes a little too far, then settles).

### Typing and counting

```toml
text = "Make me a video."
typing = 1.4              # seconds to type it all
cursor = "#e9a03b"        # optional, a bar that shows while typing
```

```toml
text = "{} frames"        # {} is replaced by the number
count = { from = 0, to = 1800, start = 0.5, end = 2, ease = "out", decimals = 0, commas = true }
```

Typing starts at the item's `start`. While a number counts, every digit is equally wide so the text doesn't shake.

### Copies

```toml
type = "circle"
at = ["50%", "20%"]
radius = 14
copies = { count = 24, turn = 15, around = ["50%", "50%"], delay = 0.02 }
```

`step = [40, 0]` moves each copy a bit further, `turn` rotates each one further around the point `around` (default the centre), and `delay` starts each one later. Every copy follows the same moves, so one dot that flies outwards becomes a ring. Up to 1000 copies.

### Glow, shadow and blur

```toml
glow = { blur = 60 }                                      # in the item's own colour, or set colour
shadow = { blur = 50, offset = [0, 30], colour = "#00000066" }
blur = 120                                                # blurs the item itself
```

`glow = {}` and `shadow = {}` use sensible defaults. A large blurred circle behind everything makes a soft light. Text that types or counts can't have these, and pixel art can't be blurred.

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
