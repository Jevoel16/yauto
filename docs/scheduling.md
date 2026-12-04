# Run it every day

Windows Task Scheduler runs `upload` once a day. Build first, so the task runs the compiled code:

```powershell
npm run build
```

Then create the task (change the time and path if you need to):

```powershell
schtasks /Create /SC DAILY /ST 18:00 /TN "youtube-auto upload" /TR "cmd /c cd /d C:\Users\Admin\Desktop\youtube-auto && npm start -- upload >> upload.log 2>&1"
```

The laptop has to be on at that time. To catch up after it was off, open Task Scheduler, find **youtube-auto upload**, and under **Settings** tick **Run task as soon as possible after a scheduled start is missed**.

Check the log or the queue whenever you like:

```powershell
npm start -- queue
```

To remove the task:

```powershell
schtasks /Delete /TN "youtube-auto upload" /F
```

Rebuild with `npm run build` after pulling changes.
