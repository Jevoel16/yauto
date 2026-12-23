---
name: video
description: Make a video of an exact length from a prompt with the local videogen CLI. Use when the user asks to make, create or render a video, intro, outro, promo, Short, Reel, explainer or animated clip, or to change the length or story of one made this way, in any project. Also when the user gives a story idea to animate. Writes the story and storyboard for approval first when the video tells one, then a TOML scene file with animated text and shapes, pixel art, voice-over in English or Taglish, music or local footage, checks sample frames, renders an MP4 and reports its measured length. Also prepares a finished video for the user's yauto upload queue. Not for editing on YouTube.
---

# Videos with videogen

`videogen` is installed at `C:\Users\Admin\.cargo\bin\videogen.exe` (on PATH). Source: `C:\Users\Admin\Desktop\Coding Subjects\Projects\videogen`. Read `docs/spec.md` there before writing a scene file, and `examples/` for one of each kind.

## Steps

1. **Settle four things.** Take them from the prompt and ask, in one question card, only for what it leaves open:
   - length in seconds (always needed)
   - shape: `landscape` for YouTube or a presentation, `vertical` for Shorts, Reels or TikTok, `square` for a feed post
   - scene types: animated text and shapes, pixel art, local footage, or a mix
   - sound: silent, an audio file of theirs, a Windows voice-over, or voice over music
   Language isn't a question: use English unless the user says Taglish or Tagalog (see "Language" below).
   "Make a 20-second vertical intro for Hati, no sound" settles everything, so don't ask.
2. **Pick the folder.** Use the project's own video or media folder if it has one. Otherwise use `C:\Users\Admin\Desktop\Coding Subjects\Projects\videogen\out\<name>\`, which git ignores.
3. **Gather the facts.** For a video about a project, read its README and colours first, so the words and palette are real. Never invent features or numbers.
4. **Story first, when there is one.** Follow "Story and storyboard" below and wait for the user's yes before animating.
5. **Write `<name>.toml`.** Use `fps = 30` unless asked. Leave `duration` off the last scene so it fills the rest. Give each scene one idea, keep text on screen for at least 1 s per 3 words, and keep it 5% away from the edges.
6. **Check it:** `videogen check <name>.toml`. Fix what it names and run it again until it prints `ok:`. It also prints how long each line of speech is.
7. **Look before rendering.** For the middle of every scene and of every transition: `videogen frame <name>.toml -o <name>-<n>.png --at <seconds>`, then open the PNG with the Read tool. Fix overlaps, cut-off text, weak contrast and empty frames. Delete the PNGs afterwards.
8. **Render:** `videogen render <name>.toml -o <name>.mp4`. Run it in the background when the video is longer than about 2 minutes.
9. **Report** the `measured:` line exactly as printed, the paths of the MP4, the scene file and `story.md` if there is one, and send the MP4 so the user can watch it. Say that the scene file is the source to change.

## Story and storyboard

Use this when the prompt has characters, a plot or a message to build up, when the user asks for a story, or when the video is 20 seconds or longer and the prompt doesn't already say what happens in it. Skip it for intros, outros, title cards and length changes unless they ask for a story, and whenever the user says "just make it".

1. **Write the full story** from the user's idea, in plain prose they can enjoy reading. Give it a title, who is in it and what they want, a beginning, a problem, a turn and an ending, plus the mood. Keep the user's own characters, names and ending; what you add fills the gaps. Size it to the length: about one story beat per 4 to 6 seconds, so 30 seconds holds 5 to 7.
2. **Only write what videogen can show:** pixel characters, shapes, text, images and clips already on disk. No realistic actors, lip movement or crowds of different people. If the idea needs one, say so and offer the closest version.
3. **Save it as `story.md`** next to where the scene file will go, and show the whole story in chat.
4. **Ask for approval in one question:** animate it, or change it. On changes, rewrite the story and ask again. Write no scene file before the yes.
5. **Turn the approved story into a storyboard** table in the same `story.md`, and show it before animating:

   | # | Time | On screen | Words or voice-over | Sound | Into the next scene |
   |---|---|---|---|---|---|

   The times are when each scene takes over, so an overlapping transition belongs to the scene it leads into. They start at 0, leave no gaps and end on the exact length. Every story beat has a row, and each row becomes one scene with the same name in the TOML. Check that spoken words fit: about 2.5 words a second. The storyboard follows the approved story, so it needs no second approval unless something in the story had to change.
6. **Animate from the storyboard.** Make each character once as a sprite with the poses the story needs (stand, walk, react) and reuse it, so it looks the same in every scene. When checking frames, compare each one with its row.

For later changes, edit `story.md` first, then only the scenes it affects. A changed plot or ending needs a new yes; a changed colour or word doesn't.

## Language

English is the default. When the user asks for Taglish or Tagalog, or for another version of a finished video:

- Write it the way young Filipinos really talk, not as a word-for-word translation. Taglish keeps everyday English words (power, block, hero, team) and uses Tagalog for the feeling and the jokes. Names stay the same.
- Change the narration, captions, speech bubbles and signs together, and show the new narration to the user before rendering.
- Keep each version in its own files: `<name>-english`, `<name>-taglish`. The scenes, characters and total length stay the same. Speech lengths differ, so time the scenes again.
- Kokoro and the Windows voices only speak English and mangle Tagalog. Use Gemini or a recording. Gemini lists Filipino as supported; put "natural Taglish, like a young Filipino YouTuber" in the style.

## Changing the length

`videogen render <name>.toml -o <name>.mp4 --duration 30` stretches or shrinks every scene and movement to fit. Speech keeps its speed, so a shorter video can fail with "the speech is X s long". Then shorten the text.

If a length isn't a whole number of frames, videogen names the two nearest ones. Offer those, or a different `fps`. Don't round without saying so.

## Making parts

- **Motion and depth:** use `typing` and `count` instead of one item per letter or number, `copies` with `turn` for rings and trails, `path` and `orbit` for curves, and `glow`, `shadow`, a large blurred circle and a slow `camera` push so scenes don't look flat. `examples/effects.toml` shows each one.
- **Pixel art:** make sprites with the `sprite` skill, then use the `.toml` in a `sprite` item. Use one `pixel` value for the whole scene.
- **Voice-over:** three services, set in `[narrator]`. After writing the lines, run `videogen narrate <name>.toml` before `check`, then time the scenes from the lengths it prints. Start a line after its scene's transition.
  - **Kokoro** is the default for English, and needs no `[narrator]` table: free, offline, no limits. The user picked three voices. **Fenrir** is the main narrator, **Michael** the second voice (calm explaining, a contrasting narrator) and **Heart** the warm one (gentle scenes, female characters). Use one voice for a short video. In a story, change voice by chapter or character, not line by line. It can't change its mood, so use `rate` (-2 for sad, 2 for exciting) and the words.
  - **Gemini** when the user wants real emotion, or Taglish or Tagalog. Write `style` like a note to an actor, and give sad or scary lines their own. Lively voices: Puck, Laomedeia (upbeat), Fenrir (excitable), Sadachbia (lively). The free limit was 10 requests a day and each line is one, so tell the user how many days the lines need before starting. If there is no key, give them the steps in `docs/spec.md` and never ask for the key itself.
    It must stay free. The key's project is free only while it has no billing account, and the request can't force that. Before the user's first Gemini line, have them confirm that "Billing Tier" says Free at https://aistudio.google.com/projects. Never suggest turning on billing.
  - **A recording** works too: `file = "line-01.m4a"`. Windows voices are the last resort: flat and English only.
  For a narrator the user hasn't heard, make a sample of one or two lines first.
- **Music:** only a file the user gives you, or one whose licence allows it. Never download copyrighted music.
- **Realistic footage:** use clips already on disk with `[scenes.clip]`. videogen doesn't make AI footage. If the user wants some, `docs/footage-services.md` compares services. Never sign up, pay or ask for a key.

## Sending a video to yauto

yauto (`C:\Users\Admin\Desktop\youtube-auto`) uploads to the user's YouTube channel. It takes whatever is in its `queue` folder, in name order. Only do this when the user asks to send, queue or upload a video. Never run yauto's `upload` yourself.

1. **Prepare next to the MP4**, with one shared name such as `001-the-empty-block`. Look in the queue folder for the next free number.
   - `.json` with `title` (1 to 100 characters), `description`, `tags`, `thumbnail` and `privacy`. No other fields except `publishAt`, `categoryId` and `madeForKids`, and no `<` or `>` in the text.
   - `.png` thumbnail, 1280x720 and under 2 MB: make a landscape scene file and use `videogen frame`.
2. **Set `privacy` to `"private"`** unless the user chose otherwise. yauto's own default is public. `publishAt` (with a time zone) makes the video public at that time, so it can't be combined with private.
3. **Ask about `madeForKids`** when the video could appeal to children. It's a legal statement, so the user decides. Don't guess.
4. **Show the user** the title, description, tags, thumbnail, privacy and the made-for-kids choice, and ask in one question whether to copy it to the queue.
5. **On their yes, copy** the `.png` and `.json` first and the `.mp4` last, so a run in between can't pick up half a set. Keep the originals: yauto deletes its copy after YouTube has finished. Then tell them to run `npm run dev -- queue` to check it and `npm run dev -- upload` to send it.

Vertical videos up to 3 minutes become Shorts. Longer ones are normal videos. yauto can cut a Short from any video: `npm run dev -- shorts <video> <start> <end>`.

## If FFmpeg isn't found

It was installed with winget, and apps opened before that don't see it. Ask the user to restart the app or terminal. Don't install it again.
