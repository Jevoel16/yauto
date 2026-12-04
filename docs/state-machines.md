# State machines

## Queue item

Owner: `src/queue/item-machine.ts`. Stored per video file in `<QUEUE_DIR>/state.json`. A file with no entry is `queued`.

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

- Local files are only deleted on `uploaded → cleaned`, so a video is never lost before YouTube has it.
- A thumbnail failure happens after `UPLOAD_OK` and only logs a warning, so it can't cause a second upload.
- An item stuck in `uploading` after a crash may already be on YouTube. It is retried, which can create a duplicate. That's rarer and easier to fix than losing a video.
