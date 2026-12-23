# Run it every day

Windows Task Scheduler runs `upload` once a day. Build first, so the task runs the compiled code:

```powershell
npm run build
```

Then create the task (change the time and path if you need to):

```powershell
schtasks /Create /SC DAILY /ST 18:00 /TN "Yauto upload" /TR "cmd /c cd /d C:\Users\Admin\Desktop\youtube-auto && npm start -- upload >> upload.log 2>&1"
```

By default Windows skips the task on battery, stops it when you unplug, and doesn't catch up after the laptop was off. Change all three:

```powershell
Set-ScheduledTask -TaskName "Yauto upload" -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable)
```

If you use Facebook, add a second task an hour later, and change its settings the same way:

```powershell
schtasks /Create /SC DAILY /ST 19:00 /TN "Yauto facebook" /TR "cmd /c cd /d C:\Users\Admin\Desktop\youtube-auto && npm start -- facebook >> facebook.log 2>&1"
```

Check the log or the queue whenever you like:

```powershell
npm start -- queue
```

To remove the task:

```powershell
schtasks /Delete /TN "Yauto upload" /F
```

Don't schedule `subtitles`: read what it wrote before the upload runs. Overnight videos come with their own, made from the captions.

Rebuild with `npm run build` after pulling changes.
