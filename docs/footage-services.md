# AI video services with an API

Checked on 2026-12-23 on each service's own pages. Prices are US dollars per second of finished video, before tax. Nothing here is connected to videogen: today you make a clip on the service, save it, and use it in a `clip` scene.

| Service | Price per second | Clip length | Output rights | Watch out for |
|---|---|---|---|---|
| [Google Gemini Omni Flash](https://aistudio.google.com/docs/models/gemini-omni-flash) | 360p $0.023, 720p $0.07, 1080p $0.104, 4K $0.209 (1080p and 4K are upscaled) | 3 to 15 s, 30 s with extensions, 24 fps | Google [doesn't claim ownership](https://aistudio.google.com/docs/terms) | 18+. No free tier for video. Needs a billing account |
| [xAI Grok Imagine](https://docs.grok.com/developers/pricing) | 1.5 Lite from $0.02, 1.5 from $0.08. The [model page](https://docs.x.ai/developers/models/grok-imagine-video-1.5-lite) showed higher rates for 720p and 1080p in search results | [1 to 15 s](https://docs.grok.com/developers/model-capabilities/video/generation) | Not checked, the terms page refused to load | Lite's 1080p is upscaled from 720p. Download links expire |
| [Runway](https://docs.dev.runwayml.com/guides/pricing/) | Gen-4 Turbo $0.05, Gen-4.5 $0.12. Also resells Kling, Seedance and others | Gen-4.5: 2 to 10 s | [Yours, commercial use allowed](https://runway.com/terms-of-use) | May train on what you upload and make |
| [fal.ai, Kling 4.0](https://fal.ai/models/kling/v4/text-to-video) | 720p $0.157, 1080p $0.235, 4K $0.549 | 3 to 30 s | Marked for commercial use. [Terms](https://fal.ai/terms) claim no rights in output | 18+. Credits expire after 365 days and aren't refunded |

OpenAI's Sora API [closed on 2026-09-24](https://help.openai.com/en/articles/20001152-what-to-know-about-the-sora-discontinuation), and Google's Veo 3.1 preview models [on 2026-10-22](https://aistudio.google.com/docs/video).

None of the pages read say how much credit you have to buy at once, or whether clips carry a watermark. Check both before paying.

## What a video costs

Twenty seconds of footage at 720p, made once with no retries:

| Service | Cost |
|---|---|
| Gemini Omni Flash | $1.40 |
| Runway Gen-4.5 | $2.40 |
| Kling 4.0 on fal.ai | $3.14 |

Expect two or three tries per clip, so plan for two to three times that.

## Suggestion

Gemini Omni Flash: the lowest confirmed 720p price here, clear terms, and clips up to 15 s. Try one clip by hand before building a connection, since `clip` scenes already accept the file.
