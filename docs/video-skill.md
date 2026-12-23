---
name: video
description: Make a video of an exact length from a prompt with the local videogen CLI. Use when the user asks to make, create or render a video, intro, outro, promo, Short, Reel, explainer or animated clip, or to change the length of one made this way, in any project. Writes a TOML scene file with animated text and shapes, pixel art, voice-over, music or local footage, checks sample frames, renders an MP4 and reports its measured length. Not for editing on YouTube or for uploading.
---

# Videos with videogen

`videogen` is installed at `C:\Users\Admin\.cargo\bin\videogen.exe` (on PATH). Source: `C:\Users\Admin\Desktop\Coding Subjects\Projects\videogen`. Read `docs/spec.md` there before writing a scene file, and `examples/` for one of each kind.

## Steps

1. **Settle four things.** Take them from the prompt and ask, in one question card, only for what it leaves open:
   - length in seconds (always needed)
   - shape: `landscape` for YouTube or a presentation, `vertical` for Shorts, Reels or TikTok, `square` for a feed post
   - scene types: animated text and shapes, pixel art, local footage, or a mix
   - sound: silent, an audio file of theirs, a Windows voice-over, or voice over music
   "Make a 20-second vertical intro for Hati, no sound" settles everything, so don't ask.
2. **Pick the folder.** Use the project's own video or media folder if it has one. Otherwise use `C:\Users\Admin\Desktop\Coding Subjects\Projects\videogen\out\<name>\`, which git ignores.
3. **Gather the facts.** For a video about a project, read its README and colours first, so the words and palette are real. Never invent features or numbers.
4. **Write `<name>.toml`.** Use `fps = 30` unless asked. Leave `duration` off the last scene so it fills the rest. Give each scene one idea, keep text on screen for at least 1 s per 3 words, and keep it 5% away from the edges.
5. **Check it:** `videogen check <name>.toml`. Fix what it names and run it again until it prints `ok:`. It also prints how long each line of speech is.
6. **Look before rendering.** For the middle of every scene and of every transition: `videogen frame <name>.toml -o <name>-<n>.png --at <seconds>`, then open the PNG with the Read tool. Fix overlaps, cut-off text, weak contrast and empty frames. Delete the PNGs afterwards.
7. **Render:** `videogen render <name>.toml -o <name>.mp4`. Run it in the background when the video is longer than about 2 minutes.
8. **Report** the `measured:` line exactly as printed, the paths of the MP4 and the scene file, and send the MP4 so the user can watch it. Say that the scene file is the source to change.

## Changing the length

`videogen render <name>.toml -o <name>.mp4 --duration 30` stretches or shrinks every scene and movement to fit. Speech keeps its speed, so a shorter video can fail with "the speech is X s long". Then shorten the text.

If a length isn't a whole number of frames, videogen names the two nearest ones. Offer those, or a different `fps`. Don't round without saying so.

## Making parts

- **Motion and depth:** use `typing` and `count` instead of one item per letter or number, `copies` with `turn` for rings and trails, `path` and `orbit` for curves, and `glow`, `shadow`, a large blurred circle and a slow `camera` push so scenes don't look flat. `examples/effects.toml` shows each one.
- **Pixel art:** make sprites with the `sprite` skill, then use the `.toml` in a `sprite` item. Use one `pixel` value for the whole scene.
- **Voice-over:** `videogen voices` lists the names. Speech runs at about 2.5 words a second. Start a line after its scene's transition.
- **Music:** only a file the user gives you, or one whose licence allows it. Never download copyrighted music.
- **Realistic footage:** use clips already on disk with `[scenes.clip]`. videogen doesn't make AI footage. If the user wants some, `docs/footage-services.md` compares services. Never sign up, pay or ask for a key.

## If FFmpeg isn't found

It was installed with winget, and apps opened before that don't see it. Ask the user to restart the app or terminal. Don't install it again.
