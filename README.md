<a id="top"></a>

<h1 align="center">Yauto</h1>
<p align="center">Makes my videos from a prompt, uploads one to YouTube a day, cuts Shorts and tracks progress toward monetization.</p>

<p align="center">
  <a href="https://github.com/Jevoel16/yauto/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Jevoel16/yauto/ci.yml?branch=main&label=CI&style=flat" alt="CI"></a>
  <img src="https://img.shields.io/badge/version-0.0.0-blue?style=flat" alt="Version 0.0.0">
  <img src="https://img.shields.io/badge/platform-Windows%20CLI-lightgrey?style=flat" alt="Platform: Windows CLI">
  <img src="https://img.shields.io/badge/Node.js-26-green?style=flat" alt="Node.js 26">
</p>

<p align="center">
  <a href="#about">About</a> · <a href="#features">Features</a> · <a href="#tech-stack">Tech Stack</a> · <a href="#architecture">Architecture</a> · <a href="#getting-started">Getting Started</a> · <a href="#configuration">Configuration</a> · <a href="#usage">Usage</a>
</p>

---

## About

I make short animated stories for my channel. I built this so I can make a week of videos in one go, drop them in a folder and have them go out one a day without opening YouTube Studio. It also tells me how far the channel is from the Partner Program thresholds. It only uploads videos I made: see [docs/growth.md](docs/growth.md) for why reuploads don't work. Design choices are in [docs/decisions.md](docs/decisions.md).

## Features

- Makes videos of an exact length from a text scene file: animation, voice-over in English or Taglish, music ([video/](video/README.md)).
- Makes a list of topics into videos overnight, and keeps them out of the queue until I approve each one ([docs/overnight.md](docs/overnight.md)).
- Makes one landscape video of 8 to 15 minutes a week, with several origins as chapters. It waits for my approval too.
- Uploads the next video in a folder each time it runs, together with its version in another language, with title, description, tags, thumbnail and an optional publish time.
- Adds each upload to a YouTube playlist, and creates the playlist the first time.
- Writes subtitles from the speech, in English or Filipino, and adds them on both sites ([docs/subtitles.md](docs/subtitles.md)).
- Deletes the local video and the files it was made from on a later run, once YouTube has finished processing it.
- Continues a failed or interrupted upload where it stopped. After 3 failed runs it waits for you.
- Cuts a vertical 1080x1920 Short from any of your videos in one command.
- Charts daily views, watch hours and subscribers, estimates when each monetization target is reached at the pace of the last 28 days, and names the one to focus on next.
- A local dashboard shows the upload schedule, subscribers, watch hours and Shorts views against each monetization target, including the higher ad revenue one that starts on February 1, 2027, with buttons to upload the next video and retry a stuck one.
- Posts the same videos to a Facebook Page, as reels when they are short enough ([docs/facebook.md](docs/facebook.md)).
- Runs daily from Windows Task Scheduler.

## Tech Stack

Node.js 26.13.1 · TypeScript 6.0.3 · ffmpeg-static 5.3.0 · YouTube Data API v3 · YouTube Analytics API v2 · Meta Graph API v27.0 · Rust 1.100.0 for the video maker

## Architecture

```mermaid
flowchart LR
  Claude[Claude: story and scenes] --> Video[video/: videogen]
  Video -->|MP4, details, thumbnail| Review{I approve it}
  Review --> Queue
  Task[Task Scheduler] --> CLI[cli.ts]
  CLI --> Web[web/server.ts]
  Browser[Dashboard page] --> Web
  Web --> Services
  CLI --> Services[services/]
  Services --> Queue[(queue folder + state.json)]
  Services --> Auth[auth/oauth.ts]
  Services --> YT[YouTube Data + Analytics APIs]
  Services --> FB[Facebook Graph API]
  Services --> FF[ffmpeg]
```

The upload lifecycle, the overnight topics and the dashboard's loading and action states are small state machines: [docs/state-machines.md](docs/state-machines.md). Security notes for the dashboard are in [docs/security.md](docs/security.md).

## Getting Started

Needs Node.js 26 and a Google Cloud OAuth client ([docs/setup.md](docs/setup.md)).

```powershell
git clone https://github.com/Jevoel16/yauto.git
cd yauto
npm install
copy .env.example .env
npm run dev -- auth
```

That's all the uploader needs. To make videos too, follow [Getting Started in video/](video/README.md#getting-started).

## Configuration

Set the variables in `.env`, using `.env.example` as the template.

<details>
<summary>Variables</summary>

| Name               | Required | Default                             | What it is                               |
| ------------------ | -------- | ----------------------------------- | ---------------------------------------- |
| `YT_CLIENT_ID`     | yes      |                                     | OAuth client ID (Desktop app)            |
| `YT_CLIENT_SECRET` | yes      |                                     | OAuth client secret                      |
| `PORT`             | no       | `5317`                              | Local port for sign-in and the dashboard |
| `QUEUE_DIR`        | no       | `queue`                             | Folder with the videos to upload         |
| `TOKEN_PATH`       | no       | `%LOCALAPPDATA%\yauto\youtube.json` | Where the sign-in token is saved         |
| `TOPICS_DIR`       | no       | `video/out`                         | Overnight topic list and its videos      |
| `WHISPER_MODEL`    | no       | `~\.yauto\whisper.bin`              | Speech model for the subtitles           |
| `FB_APP_ID`        | no       |                                     | Meta app ID, only for Facebook           |
| `FB_APP_SECRET`    | no       |                                     | Meta app secret, only for Facebook       |
| `FB_PAGE_ID`       | no       |                                     | Which Page to use, if you manage several |

</details>

## Usage

In Claude, ask for a video, for example "make a 40-second Taglish story about a knight who's afraid of slimes", then "send it to yauto". Claude shows the title, description and thumbnail, and queues it once I say yes. For several videos at once, type `/overnight` with one topic per line and review them in the morning ([docs/overnight.md](docs/overnight.md)). To pick the theme of the next long video, save it in a text file and run `npm run dev -- topics add-long theme.txt`. Any other video works by hand:

Put a video and a `.json` file with the same name in the queue folder. Files upload in name order, so number them. Files with the same number, such as `001-sea.mp4` and `001-sea-taglish.mp4`, go out on the same day. An approved long video is named `long-01-...` and goes out next to the next day's videos.

```
queue/
  001-the-empty-block.mp4
  001-the-empty-block.json
  001-the-empty-block.png
```

```json
{
  "title": "The boy born without a power",
  "description": "In Brickhaven, everybody gets a power at ten. Milo didn't.",
  "tags": ["animation", "short story", "superhero"],
  "thumbnail": "001-the-empty-block.png",
  "publishAt": "2026-12-10T18:00:00+08:00"
}
```

Then:

```powershell
npm run dev -- dashboard
npm run dev -- upload
npm run dev -- subtitles
npm run dev -- facebook
npm run dev -- queue
npm run dev -- status
npm run dev -- topics
npm run dev -- shorts videos\the-empty-block.mp4 1:20 2:05
```

`dashboard` opens on http://127.0.0.1:5317 (the same port as sign-in, so don't run both at once). Upload next asks before it sends anything.

Optional fields: `privacy` (`public`, `unlisted`, `private`; default `public`), `categoryId` (default `"1"`, Film & Animation), `madeForKids` (default `false`), `facebook` (default `true`; `false` keeps the video off the Facebook Page), `language` (`en` or `fil`, default `en`, used for the subtitles), `playlist` (the title of a playlist on your channel). A video with any other field in its `.json` is skipped, so a typo can't make a private video public. `publishAt` needs a time zone and only works with `public`, because YouTube makes the video public at that time. To upload every day, see [docs/scheduling.md](docs/scheduling.md).

<details>
<summary>Scripts</summary>

| Script                     | What it does               |
| -------------------------- | -------------------------- |
| `npm run dev -- <command>` | Run the CLI from source    |
| `npm run build`            | Compile to `dist/`         |
| `npm start -- <command>`   | Run the compiled CLI       |
| `npm test`                 | Unit and integration tests |
| `npm run lint`             | ESLint and Prettier check  |
| `npm run format`           | Format with Prettier       |
| `npm run typecheck`        | Type check                 |

</details>

<details>
<summary>Project structure</summary>

| Folder    | What's in it                                                               |
| --------- | -------------------------------------------------------------------------- |
| `video/`  | videogen, the Rust program that makes the videos                           |
| `src/`    | CLI, dashboard server, services, queue, YouTube, Facebook and auth modules |
| `public/` | Dashboard page: HTML, CSS and browser JavaScript                           |
| `test/`   | `node:test` tests                                                          |
| `docs/`   | Setup, scheduling, decisions and growth notes                              |

</details>

<p align="right"><a href="#top">Back to top</a></p>
