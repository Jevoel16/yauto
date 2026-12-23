# Security Policy

## Supported versions

Only the latest release on `main` gets security fixes.

| Version        | Supported |
| -------------- | --------- |
| Latest release | Yes       |
| Older releases | No        |

## Reporting a vulnerability

Please report it privately by email, not in a public issue: send it to [sprucetrap16@gmail.com](mailto:sprucetrap16@gmail.com) with the subject "Security: Yauto". Only I read that inbox.

Include:

- the page, endpoint or file affected
- the steps to reproduce it
- what an attacker could do with it

## What happens next

1. You get a reply within 7 days confirming the report.
2. I check the issue and tell you whether it's accepted, with an expected fix date.
3. Once it's fixed and released, the advisory is published. You're credited by name or handle unless you ask not to be.

## Scope

In scope: the code in this repository.

Out of scope:

- Your own Google OAuth client and tokens on your machine (keep them private; they never belong in the repo)
- Scene files and folders in `video/` that an attacker already controls. videogen is a local tool, and only `videogen narrate` uses the network, to send narration text to Google when a key is saved
- Bugs in FFmpeg, Kokoro, VoxCPM2 or llama.cpp themselves, which you install separately
- Reports from automated scanners with no working proof
- Social engineering, physical attacks and denial of service

## Good-faith research

If you follow this policy, stay in scope, avoid accessing or changing other people's data and give me time to fix the problem before telling anyone, I won't take any action against you and will treat your research as authorized.

## How the project is secured

What the app already does is listed in [docs/security.md](docs/security.md).
