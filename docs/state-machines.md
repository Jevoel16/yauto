# State machines

## Queue item

Owner: `src/queue/item-machine.ts`. Stored per video file in `<QUEUE_DIR>/state.json`. A file with no entry is `queued`. Each entry also keeps the video's size and modified time in `file`, so an entry follows its video when you rename it, and a new video under an old name starts as `queued` instead of taking over the old state. If the old one is still `uploaded`, the file is skipped until you rename or delete it, because it could be the same video saved again.

A video whose metadata file has a problem is skipped, and the reason is shown in the queue. That isn't a state: it's checked on every run, so fixing the file is enough.

| State       | Data                                                        | Meaning                                 |
| ----------- | ----------------------------------------------------------- | --------------------------------------- |
| `queued`    | `session`?                                                  | Waiting for its turn                    |
| `uploading` | `attempts`, `session`?                                      | Upload in progress                      |
| `uploaded`  | `videoId`, `thumbnailSet`?, `subtitlesSet`?, `playlistSet`? | On YouTube, local files not deleted yet |
| `cleaned`   | `videoId`                                                   | On YouTube, local files deleted (final) |
| `failed`    | `attempts`, `error`, `session`?                             | Last upload failed                      |

`session` is the resumable upload YouTube has open: its URL, plus the size and modified time of the metadata file it was opened with. Anyone with the URL can finish that upload, so the dashboard never gets it.

| From        | Event                                            | To                         |
| ----------- | ------------------------------------------------ | -------------------------- |
| `queued`    | `START_UPLOAD`                                   | `uploading` (attempts 1)   |
| `failed`    | `START_UPLOAD` (attempts < 3)                    | `uploading` (attempts + 1) |
| `failed`    | `RESET` (`retry` command)                        | `queued`                   |
| `uploading` | `SESSION_CHANGED` (opened or given up)           | `uploading`                |
| `uploading` | `UPLOAD_OK`                                      | `uploaded`                 |
| `uploading` | `UPLOAD_FAILED`                                  | `failed`                   |
| `uploading` | `POSTPONED` (out of quota or signed out)         | `failed` (attempts - 1)    |
| `uploading` | `INTERRUPTED` (found by the next run or `retry`) | `failed`                   |
| `uploaded`  | `THUMBNAIL_SET`                                  | `uploaded`                 |
| `uploaded`  | `SUBTITLES_SET`                                  | `uploaded`                 |
| `uploaded`  | `PLAYLIST_SET`                                   | `uploaded`                 |
| `uploaded`  | `PROCESSING_FAILED`                              | `failed` (attempts 3)      |
| `uploaded`  | `FILES_DELETED`                                  | `cleaned`                  |

`queued`, `uploading` and `failed` pass the session on to each other.

Any other pair throws `InvalidTransitionError`.

What must stay true:

- Every change to `state.json` happens inside `withQueueLock` (`src/queue/lock.ts`), so two processes can't overwrite each other or send the same video.
- Local files are only deleted on `uploaded → cleaned`, which needs YouTube to report the video as processed. A thumbnail is kept if it never reached YouTube or another queued video uses it. The video is deleted last, so a clean-up that stops halfway is finished by the next run.
- A video YouTube doesn't list stays `uploaded` and keeps its files and id. It may be private on another channel than the one signed in.
- A playlist failure only logs a warning. The clean-up tries once more.
- Two videos go out in one run, every English one before the first `-taglish` one (`src/queue/releases.ts`). A long one goes out next to them.
- A subtitle failure works the same way as a thumbnail one below. The clean-up tries the subtitles once more, and keeps the `.srt` if YouTube still refuses it.
- A thumbnail failure happens after `UPLOAD_OK` and only logs a warning, so it can't cause a second upload.
- The session is saved before any video bytes are sent. After a crash or a lost reply, the next try asks YouTube what it already has, then continues or takes the finished video's id. A duplicate is only possible if YouTube has dropped the session by then.

## Facebook post

Owner: `src/queue/post-machine.ts`. Stored in `<QUEUE_DIR>/facebook-state.json`, keyed by the video's size and modified time, so a renamed video keeps its entry. A video with no entry is `waiting`. It's separate from the queue item above, so a problem on one site never blocks the other.

| State        | Data                   | Meaning                                          |
| ------------ | ---------------------- | ------------------------------------------------ |
| `waiting`    |                        | Not sent yet                                     |
| `sending`    | `attempts`             | The file is on its way, nobody can see it        |
| `publishing` | `attempts`, `videoId`? | Facebook was asked to make it public             |
| `unsure`     | `videoId`?             | Facebook never answered, so the post may be live |
| `processing` | `videoId`              | Accepted, not confirmed as live yet              |
| `posted`     | `videoId`              | Live on the Page (final)                         |
| `failed`     | `attempts`, `error`    | Refused or interrupted before it was published   |
| `removed`    |                        | Deleted from the Page, or kept off it            |

| From                                                                      | Event                                  | To                       |
| ------------------------------------------------------------------------- | -------------------------------------- | ------------------------ |
| `waiting`                                                                 | `START`                                | `sending` (attempts 1)   |
| `failed`                                                                  | `START` (attempts < 3)                 | `sending` (attempts + 1) |
| `failed`, `unsure` or `removed`                                           | `RESET` (`facebook-retry`)             | `waiting`                |
| `sending`                                                                 | `PUBLISH`                              | `publishing`             |
| `sending` or `publishing`                                                 | `FAILED`                               | `failed`                 |
| `sending` or `publishing`                                                 | `POSTPONED` (signed out or limited)    | `failed` (attempts - 1)  |
| `publishing`                                                              | `ACCEPTED`                             | `processing`             |
| `publishing`                                                              | `NO_ANSWER` (lost reply, interruption) | `unsure`                 |
| `unsure` with a `videoId`                                                 | `CONFIRMED`                            | `posted`                 |
| `processing`                                                              | `CONFIRMED`                            | `posted`                 |
| `processing`                                                              | `PROCESSING_FAILED`                    | `failed` (attempts 3)    |
| `waiting`, `failed`, `processing`, `posted`, or `unsure` with a `videoId` | `REMOVE` (`facebook-remove`)           | `removed`                |

Any other pair throws `InvalidPostTransitionError`.

What must stay true:

- `publishing` is saved before Facebook is asked to publish, so a crash can't lead to a second post.
- Only `facebook-retry` sends an `unsure` video again.
- While Facebook is connected, `uploaded → cleaned` on the queue item also needs `posted` or `removed` here, unless the video isn't meant for Facebook.

## Overnight topic

Owner: `src/topics/topic-machine.ts`. Stored in `<TOPICS_DIR>/topics.json`. How the run works is in [overnight.md](overnight.md).

| State      | Data                             | Meaning                                        |
| ---------- | -------------------------------- | ---------------------------------------------- |
| `waiting`  | `attempts`, `note`?              | Made on the next run. `note` is what to change |
| `making`   | `attempts`, `startedAt`, `note`? | The agents are working on it                   |
| `review`   |                                  | Finished, waiting for my decision              |
| `failed`   | `attempts`, `error`, `note`?     | Couldn't be made, or the run stopped           |
| `queued`   | `video`                          | Copied to the queue                            |
| `released` | `video`, `videoId`               | Uploaded, working files deleted (final)        |
| `dropped`  |                                  | Not wanted (final)                             |

| From                            | Event                                                             | To                      |
| ------------------------------- | ----------------------------------------------------------------- | ----------------------- |
| `waiting`                       | `START`                                                           | `making` (attempts + 1) |
| `failed`                        | `START` (attempts < 3)                                            | `making` (attempts + 1) |
| `making`                        | `READY`                                                           | `review`                |
| `making`                        | `FAILED`                                                          | `failed`                |
| `making`                        | `INTERRUPTED` (still `making` after 3 hours, 12 for a long video) | `failed`                |
| `review`                        | `APPROVE`                                                         | `queued`                |
| `queued`                        | `RELEASED` (the queue item is `cleaned`)                          | `released`              |
| `review` or `failed`            | `REDO`                                                            | `waiting` (attempts 0)  |
| `waiting`, `review` or `failed` | `DROP`                                                            | `dropped`               |

Any other pair throws `InvalidTransitionError`.

What must stay true:

- `queued` is only reached from `review`, through `topics approve`. Approving sets `privacy` and `madeForKids`, and `READY` refuses a video whose details already hold them.
- `READY` checks that the video, thumbnail, subtitles, story and details exist, and that the video is newer than `startedAt`.
- One topic is `making` at a time.
- `READY` also refuses a long video that isn't landscape or isn't 8 to 15 minutes.
- Approving a short English video adds its Taglish version as a new topic with `taglishOf`. It's made before other waiting topics, and only approved after the English one, because it takes over its queue number.
- An English video's working files stay until its Taglish version is `queued`, `released` or `dropped`.
- Topics are never removed from the file, so a subject can't be added twice.
- Working files are only deleted on `queued → released`, after the queue has deleted the video.
- The video is copied to the queue under a temporary name and renamed last, so an upload can't send half a file.

## Dashboard panel load

Owner: `public/machines.js` (`loadTransition`). One per panel: the schedule and the Partner Program numbers.

| State     | Data    | Screen                            |
| --------- | ------- | --------------------------------- |
| `loading` |         | Skeleton rows that reserve room   |
| `ready`   | `data`  | The list or the scrubber bars     |
| `empty`   |         | "Nothing lined up." message       |
| `failed`  | `error` | Error text and a Try again button |

| From                         | Event               | To        |
| ---------------------------- | ------------------- | --------- |
| `loading`                    | `LOADED` (empty)    | `empty`   |
| `loading`                    | `LOADED` (has data) | `ready`   |
| `loading`                    | `FAILED`            | `failed`  |
| `ready`, `empty` or `failed` | `RELOAD`            | `loading` |

## Dashboard action

Owner: `public/machines.js` (`actionTransition`). Upload next and Retry share it, so only one change runs at a time and every button is disabled while it does. The queue lock also refuses a second upload, from any process, with 409.

| State     | Data    | Screen                                  |
| --------- | ------- | --------------------------------------- |
| `idle`    |         | Nothing                                 |
| `sending` | `label` | "Uploading 001-recap.mp4…", buttons off |
| `done`    | `lines` | What the upload or retry printed        |
| `failed`  | `error` | The error message                       |

| From                       | Event    | To        |
| -------------------------- | -------- | --------- |
| `idle`, `done` or `failed` | `SEND`   | `sending` |
| `sending`                  | `DONE`   | `done`    |
| `sending`                  | `FAILED` | `failed`  |

Any other pair throws in both machines.
