# Google Cloud setup

The app talks to YouTube through your own Google Cloud project. This takes about 15 minutes, once.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project, e.g. `yauto`.
2. Under **APIs & Services > Library**, enable **YouTube Data API v3** and **YouTube Analytics API**.
3. Under **Google Auth Platform > Branding**, fill in the app name and your email. Pick **External** as the audience.
4. Under **Audience > Test users**, add the Google account you sign in with. If you skip this, sign-in stops at "Access blocked: ... has not completed the Google verification process" (Error 403: access_denied). If the channel is a Brand Account, add the personal account that manages it.
5. Under **Data Access**, add these scopes:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/yt-analytics.readonly`
   - `https://www.googleapis.com/auth/youtube.force-ssl` (for subtitles)
6. Under **Clients**, create an OAuth client of type **Desktop app**. Copy the client ID and secret into `.env` (see `.env.example`).
7. Run `npm run dev -- auth` and sign in with the account that owns the channel.

## The API audit

Google locks every video uploaded through an unverified API project to **private**. You can still watch it in YouTube Studio, but you can't make it public until the project passes an audit.

Request it with the [YouTube API Services audit form](https://support.google.com/youtube/contact/yt_api_form). Say the app uploads your own videos to your own channel, once a day. Until it's approved, publish each upload by hand or keep using YouTube Studio for public videos.

## Quota

New projects get 10,000 quota units a day. Check the current cost of `videos.insert` on the [quota calculator](https://developers.google.com/youtube/v3/determine_quota_cost); a day's two or three uploads fit, with their thumbnails, subtitles and playlists. If you hit the limit, the app says so and the video stays in the queue for the next run.

## Test-mode sign-ins expire

While the OAuth app is in **Testing**, Google expires the refresh token after 7 days, and `upload` will ask you to run `auth` again. Publishing the OAuth app (Audience > Publish app) stops that. Google may ask you to verify the app because the scopes are sensitive.
