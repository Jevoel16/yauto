# Overnight videos

I give Claude a list of topics before bed and watch the finished videos in the morning. Nothing reaches the upload queue until I approve that video.

## Use it

Start a Claude session in this folder and list the topics:

```
/overnight
why the sea is salty
why flamingos are pink, Taglish, 45 seconds
where thunder comes from
```

Without other wishes, a video is vertical, 60 to 80 seconds and in English. In the morning, say "show me the videos". For each one I approve it, ask for a change, or drop it. An approval also needs who can see the video and whether it's made for kids.

The last two choices can be given once for a whole list. Every video still waits for my approval.

## Two languages

Every English video gets a Taglish version. Approving the English one adds it to the list, next in line. It's checked and approved like any other video. Then it goes to the queue under the same number. Two videos go out a day: the English ones first, then the Taglish ones once no English video is left. When only one English video is left, a Taglish one fills the day.

YouTube gets two playlists: "The Origin of Things" and "Ang Pinagmulan ng mga Bagay (The Origin of Things, Tagalog)". Each video is added to the one in its language after its upload.

A changed video is made again on the next run: say "continue the topics". The same words pick up a run that stopped halfway.

Before leaving the PC: plug it in, keep the lid open and the Claude app running, and wait for the first topic to start, in case Claude asks for a permission.

## One long video a week

Shorts watched in the Shorts Feed add no watch hours, so once a week the agents make a landscape video of 8 to 15 minutes: three to five origins inside one connected story. [growth.md](growth.md) has the numbers it's for.

A scheduled task in the Claude app starts it on Sundays at 4:30 PM, just after Gemini's daily limit resets. It uses most of that day's limit. To choose the theme myself, I add it before Sunday. Otherwise the agents pick one that was never on the list:

```powershell
npm run dev -- topics add-long theme.txt
```

If last week's long video is still waiting for me, no new one is made. After my approval it's named `long-01-...` and goes out with the next day's Shorts instead of behind the whole queue. It gets no Taglish version unless I ask for one with `topics taglish`.

## Who does what

| Agent            | Job                                                                       |
| ---------------- | ------------------------------------------------------------------------- |
| `story-writer`   | Looks up the facts, writes the story and the storyboard                   |
| `video-animator` | Makes the voice, art, music, video, thumbnail and YouTube details         |
| `video-checker`  | Watches the result without having made it, checks the facts, lists faults |

The `overnight` skill runs them on one topic at a time. The checker can send a video back twice. After that the topic is marked as failed and the next one starts.

## What stops a video from going out by itself

- `topics approve` is the only step that copies a video to the queue, and it only accepts one that is ready to watch.
- The skill runs it only after my yes to that video.
- [guard.ts](overnight/guard.ts) refuses commands from the three agents that name the queue, yauto or git. It catches mistakes. It can't stop a script written to get around it.

## The list

It's in `video/out/topics.json`, next to the videos, and git ignores both. Every topic stays on it for good, so the same subject is never made twice. The states are in [state-machines.md](state-machines.md#overnight-topic).

```powershell
npm run dev -- topics
npm run dev -- topics add topics.txt
npm run dev -- topics add topics.txt public not-kids
npm run dev -- topics taglish 2 3
npm run dev -- topics redo 3 make the ending slower
npm run dev -- topics drop 4
npm run dev -- topics approve 1 public not-kids
```

## Voices

The first 20 topics use Gemini when its free limit allows, and a local voice otherwise. After those, I make one story a day in both languages, read only by Gemini. If its limit runs out, the video waits for the next day.

## Disk space

The upload that deletes a video from the queue also deletes its folder in `video/out/`: art, voices, music, scripts, everything except `story.md` (a few KB), so later stories don't repeat it. That's one to two days after the video went out, when YouTube and Facebook both have it. Don't rename a video in the queue folder, or its working files stay.

## Install the agents

Git ignores `.claude/`, so the originals are in `docs/overnight/`. Copy them after every change, then start a new Claude session:

```powershell
New-Item -ItemType Directory -Force .claude\agents, .claude\skills\overnight
Copy-Item docs\overnight\story-writer.md, docs\overnight\video-animator.md, docs\overnight\video-checker.md .claude\agents
Copy-Item docs\overnight\skill.md .claude\skills\overnight\SKILL.md
Copy-Item docs\overnight\settings.json .claude\settings.json
```

The last file turns on the guard for the three agents. The path to `guard.ts` in it is the one on my PC. Change it if the project is somewhere else.
