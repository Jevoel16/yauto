# Overnight videos

I give Claude a list of topics before bed and watch the finished videos in the morning. A video reaches the upload queue when I approve it, or right away when I asked to queue the whole list.

## Use it

Start a Claude session in this folder and list the topics:

```
/overnight
why the sea is salty
why flamingos are pink, Taglish, 45 seconds
where thunder comes from
```

Without other wishes, a video is vertical, 60 to 80 seconds and in English. In the morning, say "show me the videos". For each one I approve it, ask for a change, or drop it. An approval also needs who can see the video and whether it's made for kids.

To skip the review, say "queue these" with the topics. Claude asks once who can see them and whether they're made for kids, and each video goes to the queue folder as soon as it's done.

A changed video is made again on the next run: say "continue the topics". The same words pick up a run that stopped halfway.

Before leaving the PC: plug it in, keep the lid open and the Claude app running, and wait for the first topic to start, in case Claude asks for a permission.

## Who does what

| Agent            | Job                                                                       |
| ---------------- | ------------------------------------------------------------------------- |
| `story-writer`   | Looks up the facts, writes the story and the storyboard                   |
| `video-animator` | Makes the voice, art, music, video, thumbnail and YouTube details         |
| `video-checker`  | Watches the result without having made it, checks the facts, lists faults |

The `overnight` skill runs them on one topic at a time. The checker can send a video back twice. After that the topic is marked as failed and the next one starts.

## What stops a video from going out by itself

- A topic without release choices stops at `review`. Only `topics approve` moves it on, and the skill runs that after my yes to the video.
- A topic gets release choices only when I ask to queue its list.
- [guard.ts](overnight/guard.ts) refuses commands from the three agents that name the queue, yauto or git. It catches mistakes. It can't stop a script written to get around it.

## The list

It's in `video/out/topics.json`, next to the videos, and git ignores both. Every topic stays on it for good, so the same subject is never made twice. The states are in [state-machines.md](state-machines.md#overnight-topic).

```powershell
npm run dev -- topics
npm run dev -- topics add topics.txt
npm run dev -- topics add topics.txt public not-kids
npm run dev -- topics redo 3 make the ending slower
npm run dev -- topics drop 4
npm run dev -- topics approve 1 public not-kids
```

## Disk space

The upload that deletes a video from the queue also deletes its folder in `video/out/`: art, voices, music, scripts, everything except `story.md` (a few KB), so later stories don't repeat it. That's one to two days after the video went out, when YouTube and Facebook both have it. Don't rename a video in the queue folder, or its working files stay.

## Install the agents

Git ignores `.claude/`, so the originals are in `docs/overnight/`. Copy them after every change, then start a new Claude session:

```powershell
New-Item -ItemType Directory -Force .claude\agents, .claude\skills\overnight
Copy-Item docs\overnight\story-writer.md, docs\overnight\video-animator.md, docs\overnight\video-checker.md .claude\agents
Copy-Item docs\overnight\skill.md .claude\skills\overnight\SKILL.md
```

The path to `guard.ts` in the agent files is the one on my PC. Change it if the project is somewhere else.
