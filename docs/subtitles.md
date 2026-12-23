# Subtitles

A subtitle file is an `.srt` with the same name as its video: `001-intro.mp4` and `001-intro.srt` in the queue folder. If it's there, yauto adds it to the video on YouTube and on the Facebook Page. Viewers can turn it on or off.

I can write the file myself, or let yauto write it from the speech:

```powershell
npm run dev -- subtitles
npm run dev -- subtitles 001-intro.mp4
```

Without a name it goes through every queued video that has no `.srt` yet. It never replaces a file that's already there. Read each new one before uploading, because names and Taglish are often misheard. In a video with no speech it can invent a line: delete that file, and don't run the command for that video again.

`"language"` in the video's `.json` says what is spoken: `"en"` (the default) or `"fil"` for Tagalog and Taglish.

## Setup

1. FFmpeg 8 or newer with Whisper, on the PATH. The full build from winget has it: `winget install Gyan.FFmpeg`.
2. A speech model from [whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp/tree/main), saved as `C:\Users\<you>\.yauto\whisper.bin`. I use `ggml-large-v3-turbo-q5_0.bin` (574 MB). `WHISPER_MODEL` in `.env` points to another place.
3. For YouTube, add the scope `https://www.googleapis.com/auth/youtube.force-ssl` under **Data Access** in Google Cloud, then run `npm run dev -- auth` again.

The speech is turned into text on this PC. Nothing is sent anywhere until the upload.

## What happens when a site refuses them

The video still goes up. YouTube is tried again when the video has finished processing, and after that the `.srt` stays in the queue folder so it can be added in YouTube Studio. Facebook is tried once, when the post is live.
