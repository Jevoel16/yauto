# Facebook setup

Yauto can also post queued videos to a Facebook Page I manage. It needs my own Meta app. This is optional: without it, nothing about the YouTube uploads changes.

## Create the app

1. Log in to Facebook with the account that manages the Page, then register at [developers.facebook.com/async/registration](https://developers.facebook.com/async/registration).
2. Open [developers.facebook.com/apps/creation](https://developers.facebook.com/apps/creation/). Give the app a name without "Facebook" or "FB" in it, e.g. `Yauto uploader`.
3. Pick the use case **Manage everything on your Page**, and **I don't want to connect a business portfolio yet**.
4. In the app's use case settings, add `pages_read_engagement` and `pages_manage_posts`. `pages_show_list` is already there.
5. Copy the app ID and app secret from **App settings > Basic** into `.env` as `FB_APP_ID` and `FB_APP_SECRET`.

## Connect the Page

1. Open the [Graph API Explorer](https://developers.facebook.com/tools/explorer) and pick the app under **Meta App**.
2. Add the three permissions above and get a **user** access token. Choose the Page when Facebook asks which ones to allow.
3. Run this and paste the token. It stays hidden while you paste.

```powershell
npm run dev -- facebook-auth
```

If the account has several Pages, the command lists their ids. Set `FB_PAGE_ID` to the right one and run it again.

Facebook sometimes lists no Pages at all, even with the right one ticked. Set `FB_PAGE_ID` then too, and the app asks for that Page directly. The id is on the Page under **About > Page transparency**.

## Post

```powershell
npm run dev -- facebook
```

Each run checks on earlier posts, then posts the next video in file name order.

- An upright video of 3 to 90 seconds, at least 540x960, goes out as a reel. Anything else goes out as a normal Page video and has to be an `.mp4`.
- A video that isn't `public` in its `.json` is never posted. Neither is one with `"facebook": false`, for a video already posted by hand.
- A video with `publishAt` waits until that time has passed.
- While Facebook is connected, `upload` keeps a video's files until Facebook has published it too.
- If Facebook never answers the publish call, the video isn't sent again. Look at the Page, then run `facebook-retry <video>` if it isn't there.
- `facebook-remove <video>` deletes a posted video from the Page for good. One that wasn't posted yet is kept off the Page, and `facebook-retry` puts it back in line. YouTube isn't affected.
- `facebook-list` shows every video on the Page with its id. `facebook-remove <id>` deletes one that was posted by hand.

## Make the posts public

While the app is **Unpublished** (older dashboards say Development), only people with a role on the app see what it posts, even though Facebook reports the post as live. Publish it under **Publish** in the app dashboard. Earlier posts then become public too. Check a post in a private window, not in your own account. Meta asks for details such as an icon, a category and links to a privacy policy and terms. [facebook-app.md](facebook-app.md) covers both, once it is on GitHub.

## When the sign-in ends

The Page token has no end date, but Meta can cancel it, for example after a password change. The app then says to run `facebook-auth` again, and the video keeps its place.
