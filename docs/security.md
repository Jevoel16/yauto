# Security

This is a local CLI with no server and no user accounts, so most of the web checklist doesn't apply.

| Item                          | Status                                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7. Secrets only on the server | The client ID and secret live in `.env`, read at startup. Nothing is shipped to a browser.                                                           |
| 8. `.env` out of git          | `.gitignore` excludes `.env*` except `.env.example`.                                                                                                 |
| 9. No secrets in logs         | Tokens are never printed. API errors show the status and Google's message only.                                                                      |
| 11. Validate input            | Every metadata file is checked by `parseMetadata` before upload. Thumbnail names can't contain a path, so they can't point outside the queue folder. |
| 18. Patch dependencies        | `npm audit --audit-level=high` runs in CI.                                                                                                           |
| 19. Security scan             | Run `/security-review` before each release.                                                                                                          |
| 26. Server-side URL fetch     | The app only calls fixed Google URLs, plus the upload URL Google returns.                                                                            |
| 27. Secret scanning           | gitleaks runs in CI.                                                                                                                                 |
| 28. Minimum data              | Read-only scopes except `youtube.upload`. No personal data is stored besides the OAuth token.                                                        |

Extra items for this app:

- The OAuth token file is written with mode `600` to `TOKEN_PATH` (default `tokens/`, git-ignored).
- Sign-in uses PKCE and a random `state`, and the callback server listens on `127.0.0.1` only, for 5 minutes at most.

Not applicable: admin routes, access control, row-level security, email verification, password hashing, cookies, SQL, XSS, uploads from users, webhooks, rate limiting, CORS, CSRF, security headers, sessions and account enumeration. The app has no server or accounts.
