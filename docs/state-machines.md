# State machines

## Queue item

Owner: `src/queue/item-machine.ts`. Stored per video file in `<QUEUE_DIR>/state.json`. A file with no entry is `queued`. Each entry also keeps the video's size and modified time in `file`, so a new video under an old name starts as `queued` instead of taking over the old state.

A video whose metadata file has a problem is skipped, and the reason is shown in the queue. That isn't a state: it's checked on every run, so fixing the file is enough.

| State       | Data                | Meaning                                 |
| ----------- | ------------------- | --------------------------------------- |
| `queued`    |                     | Waiting for its turn                    |
| `uploading` | `attempts`          | Upload in progress                      |
| `uploaded`  | `videoId`           | On YouTube, local files not deleted yet |
| `cleaned`   | `videoId`           | On YouTube, local files deleted (final) |
| `failed`    | `attempts`, `error` | Last upload failed                      |

| From        | Event                                       | To                         |
| ----------- | ------------------------------------------- | -------------------------- |
| `queued`    | `START_UPLOAD`                              | `uploading` (attempts 1)   |
| `failed`    | `START_UPLOAD` (attempts < 3)               | `uploading` (attempts + 1) |
| `failed`    | `RESET` (`retry` command)                   | `queued`                   |
| `uploading` | `UPLOAD_OK`                                 | `uploaded`                 |
| `uploading` | `UPLOAD_FAILED`                             | `failed`                   |
| `uploading` | `INTERRUPTED` (found at the start of a run) | `failed`                   |
| `uploaded`  | `FILES_DELETED`                             | `cleaned`                  |

Any other pair throws `InvalidTransitionError`.

What must stay true:

- Every change to `state.json` happens inside `withQueueLock` (`src/queue/lock.ts`), so two processes can't overwrite each other or send the same video.
- Local files are only deleted on `uploaded → cleaned`, so a video is never lost before YouTube has it.
- A thumbnail failure happens after `UPLOAD_OK` and only logs a warning, so it can't cause a second upload.
- An item stuck in `uploading` after a crash may already be on YouTube. It is retried, which can create a duplicate. That's rarer and easier to fix than losing a video.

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
