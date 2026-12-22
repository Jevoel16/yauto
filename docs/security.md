# Security

This is a local CLI with no user accounts. The only server is the dashboard, which listens on `127.0.0.1` while it runs, so most of the web checklist doesn't apply.

| Item                          | Status                                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7. Secrets only on the server | The client ID and secret live in `.env`, read at startup. The dashboard page never sees them or the token.                                           |
| 8. `.env` out of git          | `.gitignore` excludes `.env*` except `.env.example`.                                                                                                 |
| 9. No secrets in logs         | Tokens are never printed. API errors show the status and Google's message only.                                                                      |
| 11. Validate input            | Every metadata file is checked by `parseMetadata` before upload. Thumbnail names can't contain a path, so they can't point outside the queue folder. |
| 12. Block XSS                 | The dashboard builds the page with `textContent`, never `innerHTML`, and sends a CSP: `default-src 'self'`, no inline scripts or styles.             |
| 17. No stack traces           | Unexpected dashboard errors return a generic message; the stack only goes to the terminal.                                                           |
| 18. Patch dependencies        | `npm audit --audit-level=high` runs in CI.                                                                                                           |
| 19. Security scan             | Run `/security-review` before each release.                                                                                                          |
| 20. CSRF                      | Dashboard POSTs need an `Origin` of the dashboard itself and a JSON content type, so another site in the same browser can't trigger an upload.       |
| 21. Security headers          | `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` on every dashboard response.                                                    |
| 25. Limits                    | The retry request body is capped at 10 KB.                                                                                                           |
| 26. Server-side URL fetch     | The app only calls fixed Google URLs, plus the upload URL Google returns.                                                                            |
| 27. Secret scanning           | gitleaks runs in CI.                                                                                                                                 |
| 28. Minimum data              | Read-only scopes except `youtube.upload`. No personal data is stored besides the OAuth token.                                                        |

Extra items for this app:

- The OAuth token is saved in `%LOCALAPPDATA%\yauto` by default, outside the project. Only your Windows account, administrators and the system can open that folder. The file also gets mode `600`, but Windows ignores it, so a custom `TOKEN_PATH` is only as private as the folder it points to.
- Sign-in uses PKCE and a random `state`, and the callback server listens on `127.0.0.1` only, for 5 minutes at most.
- The dashboard refuses any `Host` other than `127.0.0.1:<PORT>` or `localhost:<PORT>`, which blocks DNS rebinding.
- The dashboard serves a fixed list of files from `public/`, so a request path can't read anything else.

Not applicable: admin routes, access control, row-level security, email verification, password hashing, cookies, SQL, uploads from users, webhooks, rate limiting, CORS, sessions and account enumeration. The app has no accounts and the dashboard is local only.
