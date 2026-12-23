# Contributing

Thanks for taking a look at Yauto. Small fixes and ideas are welcome. For anything bigger, open an issue first so we can agree on it before you spend time on it.

## Ground rules

- Be kind and keep feedback about the work. The [Code of Conduct](CODE_OF_CONDUCT.md) applies everywhere in this project.
- Report security problems privately, as described in [SECURITY.md](SECURITY.md), never in a public issue.

## Reporting a bug or asking for a feature

Use the issue templates on the [Issues](https://github.com/Jevoel16/yauto/issues/new/choose) tab. For a bug, include the steps to reproduce it, what you expected and what happened. For anything else, email me at [sprucetrap16@gmail.com](mailto:sprucetrap16@gmail.com).

## Setup

Follow Getting Started in the [README](README.md#getting-started).

## Branches and commits

- Branch from `main` as `feat/short-description` or `fix/short-description`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/), e.g. `feat: add CSV export` or `fix: keep the timer running after a reload`.
- The version (SemVer) is bumped once per release with `chore: release vX.Y.Z` and a tag, not in normal commits.

## Before you open a pull request

- Run the checks and make sure they pass:

  ```bash
  npm run lint
  npm run typecheck
  npm test
  ```

  For changes in `video/`, run these there instead:

  ```bash
  cargo fmt --check
  cargo clippy --all-targets -- -D warnings
  cargo test
  cargo test -- --ignored   # needs FFmpeg and a Windows voice
  ```

- Add a test for every bug fix and every new function with logic.
- Update the README in the same pull request if your change affects it (setup, features, screenshots, tech stack).
- Keep the pull request to one change, and fill in the pull request template.

## License

Yauto uses the [Sprucetrap Source-Available License](LICENSE). By submitting a contribution, you agree to its section 6: the maintainer may use, change and relicense your contribution as part of the project.
