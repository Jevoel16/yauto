# Decisions

## Length is counted in frames
- Problem: seconds are fractions, and rounding each scene separately loses or adds frames.
- Choice: turn the total into a whole number of frames first and refuse a length that isn't one. Scenes are start and end frames on that line.
- Trade-off: 7.3 s at 24 fps is refused instead of rounded. The error gives both nearest lengths to pick from.

## Stretching rounds boundaries, not lengths
- Problem: scaling three scenes and rounding each length can end a frame short.
- Choice: scale the start of each scene and round that. A scene's length is the distance to the next start, and the last one ends on the total.
- Trade-off: two scenes of equal length can differ by one frame.

## Transitions overlap
- Problem: a crossfade needs both scenes at once, so its time has to belong somewhere.
- Options: add it between scenes, take it from one scene, or overlap both.
- Choice: overlap, and count it once. It's how video editors work, and items keep moving during the transition.
- Trade-off: scene durations add up to more than the video. The error message shows the sum.

## Frames are piped to FFmpeg
- Problem: a minute of 1080p at 30 fps is 14 GB of raw pixels.
- Choice: draw one frame, write it to FFmpeg's stdin, reuse the buffer. Only the scenes on screen are loaded.
- Trade-off: FFmpeg has to be installed. It's called as a program, so its licence doesn't affect this code.

## The finished file is measured
- Problem: writing 300 frames doesn't prove the file plays 300 frames.
- Choice: `render` writes to a `.part.mp4`, measures it with `ffprobe`, then renames it. A wrong length is an error and leaves no file.
- Trade-off: a fraction of a second per render.

## One flat item struct while reading
- Problem: serde's tagged enums drop the line number and give vague errors.
- Choice: read every item into one struct with optional fields, then check which ones its type allows.
- Trade-off: the allowed fields are listed by hand in `check_kind`.

## Text is drawn at its largest size
- Problem: text that grows from 1x to 2x looks blurry if it's drawn once at 1x.
- Choice: look at the item's moves, draw the text at the largest scale it reaches and shrink from there.
- Trade-off: a bigger picture in memory for items that grow a lot.

## Sound is mixed here, not in FFmpeg filters
- Problem: the track has to be exactly as long as the video, with music that gets quieter around speech.
- Options: an FFmpeg filter graph, or decode to samples and mix them in Rust.
- Choice: mix in Rust, in blocks of 480 samples. Length is a sample count, and fades and ducking are small functions with tests.
- Trade-off: the mix is written to a temporary file first, about 11 MB per minute.

## Speech goes through Windows PowerShell
- Problem: the built-in voices are a Windows API, and calling it from Rust needs another crate.
- Choice: start `powershell.exe` with a fixed script (`src/speak.ps1`) and send the text on stdin. The text is never part of a command, so it can't run as one.
- Trade-off: about a second per line, and only the older desktop voices are available.

## Copies turn the whole drawing
- Problem: a ring of 24 moving dots took 24 items with 20 moves each, and one 30-second video grew to 717 items.
- Choice: draw one item many times, and turn or shift the whole drawing for each copy. A move away from the centre then points outwards for every copy.
- Trade-off: copies can't have different colours. Use one item per colour.

## Wide blurs are drawn small
- Problem: blurring a 1000 px glow at full size is slow and takes a lot of memory.
- Choice: draw the item at 8 / blur of its size, blur that, and scale it up. A blur hides the missing detail. Each one is made once per scene, not per frame.
- Trade-off: a glow can't change its blur over time.

## Footage comes from disk only
- Problem: AI video services change fast. Two of the best known APIs closed in autumn 2026.
- Choice: a `clip` scene takes any file, and FFmpeg resamples it to the video's size and fps. A service's output works without videogen knowing the service.
- Trade-off: making the clip is a manual step until one service is chosen. See [footage-services.md](footage-services.md).

## Voice lines are made before rendering
- Problem: natural voices come from an online service or a large local model, and a render shouldn't wait for either.
- Choice: `videogen narrate` makes the lines and saves them under a name built from the voice, mood and words. Checking and rendering only read files.
- Trade-off: one more step after changing the words.

## Three voice services in a fixed order
- Problem: Gemini acts best but has a daily limit. Kokoro is unlimited but English only with one mood. VoxCPM2 is unlimited and speaks Tagalog, but it's slower and needs a graphics card.
- Choice: try Gemini, then Kokoro, then VoxCPM2, and let one service read the whole video. Scene files name a role and a mood, and `cast.rs` translates both for each service.
- Trade-off: lines Gemini made before running out wait unused until its limit resets.

## Many lines share one Gemini request
- Problem: the free tier allows 10 requests a day, and a 5-minute story has about 60 lines.
- Choice: send up to 10 lines at once and cut the recording. `split.rs` picks the pauses that together fit the length and mood of every line, and sentences found by Windows' speech recogniser overrule it. Doubtful lines get a request of their own.
- Trade-off: the recogniser only knows English, so other languages rely on pauses and pace alone.

## videogen reads sprite specs itself
- Problem: sprites are made with spritegen, as TOML.
- Options: depend on the spritegen crate, run `spritegen.exe`, or read the format here.
- Choice: read it here, about 100 lines. The crate would bring a window library along, and running the program would make every sprite a second install.
- Trade-off: a change to the sprite format has to be made in both projects.

## Fonts
Montserrat Medium and Silkscreen are both under the SIL Open Font License, which allows bundling. Their licences are in `assets/fonts/`. Windows fonts can't be bundled, but a scene file can point at them.

## Errors are strings
- Problem: every error is printed once and nothing branches on its kind.
- Choice: functions return `Result<T, String>` with a message that names the scene, item and field, as in spritegen.
- Trade-off: callers can't match on error types.
