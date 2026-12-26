# Decisions

## Reuploading other people's videos is out of scope

- Problem: the first idea was to download anime episodes and reupload them.
- Choice: the app only handles videos I make.
- Trade-off: it can't fill a channel by itself. Reuploads fail the Partner Program review ("reused content"), collect Content ID claims and lead to strikes, so they would never get the channel monetized anyway.

## Built-in fetch instead of the googleapis package

- Options: `googleapis` (large, covers every Google API), or `fetch` against the four endpoints I use.
- Choice: `fetch`. OAuth with PKCE, the resumable upload and two reports are about 200 lines.
- Trade-off: I maintain the request shapes myself; a change in the API means editing `src/youtube/`.

## Local CLI instead of GitHub Actions

- Options: a scheduled GitHub Actions workflow, or a CLI on my laptop run by Task Scheduler.
- Choice: local CLI. The videos are on my laptop, and Actions would need them uploaded somewhere first.
- Trade-off: the laptop has to be on at the scheduled time.

## Delete only after YouTube confirms

- Choice: a later run deletes the files, once YouTube reports the video as processed. The video id comes back before processing, and processing can still fail.
- Trade-off: files stay on disk until the upload is confirmed. An interrupted run asks YouTube what it already has, so it only posts a duplicate if YouTube has dropped the upload session by then.

## The queue lock is a named pipe, not a lock file

- Problem: the dashboard and the daily task can run at the same time and post the same video twice.
- Options: a lock file holding the process ID, or a named pipe that only one process can own.
- Choice: the pipe. Windows closes it when the process ends, even in a crash, so there is no stale lock to detect.
- Trade-off: you can't see the lock in the folder, and it only works on Windows and Linux.

## ffmpeg-static for Shorts

- Options: ffmpeg installed system-wide, or the `ffmpeg-static` package.
- Choice: `ffmpeg-static`, so `npm install` is the only setup step.
- Trade-off: about 80 MB in `node_modules`.

## Node type stripping instead of a build step for dev

- Choice: `npm run dev` runs the `.ts` files directly with Node 26; `tsc` is used for type checks and for the `dist/` build the scheduled task runs.
- Trade-off: only erasable TypeScript syntax is allowed (no enums or namespaces).

## node:http dashboard instead of a framework

- Options: Express or a frontend framework, or `node:http` serving one HTML page and four JSON routes.
- Choice: `node:http` and plain browser JavaScript. It's one page that reads the same services the CLI uses, so no new dependency or build step.
- Trade-off: routing and body parsing are written by hand in `src/web/server.ts`. If the dashboard grows past a few pages, a framework would be worth it.

## Facebook has its own command and state file

- Problem: the same video should go to YouTube and a Facebook Page, and either one can be down, signed out or waiting for approval.
- Options: post to both in `upload`, or a separate `facebook` command with its own state.
- Choice: a separate command. Facebook posting works before the YouTube audit is approved, and a failure on one site doesn't use up attempts on the other.
- Trade-off: two commands to schedule. Files stay on disk until both sites have the video.

## Pasted token instead of a Facebook login page

- Options: a browser sign-in like the YouTube one, or pasting a token from Meta's Graph API Explorer.
- Choice: pasting. It's done rarely, and it saves setting up a login redirect that Meta accepts from a local program.
- Trade-off: one more manual step, repeated about every 60 days for videos that are too long for a reel.

## Subtitles come from FFmpeg's Whisper filter

- Options: a cloud speech service, a Python or npm Whisper package, or the `whisper` filter in FFmpeg 8 and newer.
- Choice: the filter. videogen already needs this FFmpeg, so it takes one model file and no new package, and the audio stays on the PC.
- Trade-off: `ffmpeg-static` is too old for it, so `subtitles` uses the FFmpeg on the PATH. It's its own command, so I can read the text before it goes out.

## The video maker lives in this repo

- Problem: I make videos with videogen and upload them with yauto, but switching between two projects for one video is slow.
- Options: keep two repos, rewrite videogen in TypeScript, or put it here as its own folder.
- Choice: `video/` holds videogen with its full history. It stays a separate Rust program with its own tests and CI job. The two only share the queue folder: videogen's output is an MP4, a `.json` and a thumbnail, the same files I could add by hand.
- Trade-off: two languages in one repo. Working on the uploader doesn't need Rust, and working on videos doesn't need Node.

## Overnight videos stop at a review step

- Problem: I want ten videos made while I sleep, but nothing published that I haven't watched.
- Options: let the agents fill the queue as private videos, or keep finished videos out of the queue until I approve each one.
- Choice: a separate topic list with a `review` state. Only `topics approve` copies a video to the queue, and it needs the privacy and made-for-kids choices as arguments.
- Trade-off: a second list next to the queue. In return, the daily upload can keep running without knowing about the agents.

## Three agents per video

- Options: one agent for a whole video, or a writer, an animator and a checker.
- Choice: three. Nobody approves the story at night, so the video gets checked by an agent that didn't make it.
- Trade-off: each agent reads the instructions and files again, which uses more of my Claude limit.

## Two versions share a queue number

- Problem: it should be clear which English and Taglish videos belong together.
- Options: a field that links two videos, or the number at the front of the file name.
- Choice: the number. It works for videos I add by hand.
- Trade-off: a video added by hand needs the right name, because nothing checks it.

## English goes out before Taglish

- Problem: with both versions on the same day, only one new story came out a day.
- Options: both versions of one story a day, or two videos a day with every English one first.
- Choice: two a day, English first. The Taglish ones follow when no English video is left, and one fills the day when a single English video remains.
- Trade-off: a Taglish version can come out days or weeks after its English one, and new English videos go ahead of it. The order goes by the `-taglish` at the end of the file name.

## Target dates come from the last 28 days

- Problem: "380 to go" doesn't say whether that's a month or ten years.
- Options: a fitted growth curve, or the average of the last 28 days carried forward.
- Choice: the average. Watch hours and Shorts views only count for 365 and 90 days, so the forecast also drops the days that fall out of that window. When the pace can't reach a target, it shows the pace that would.
- Trade-off: it ignores growth that speeds up, so the dates are late for a channel that is taking off. Nothing is stored: YouTube returns the past year on every load.
