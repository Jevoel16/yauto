<a id="top"></a>

<h1 align="center">videogen</h1>
<p align="center">Videos of an exact length from a text file.</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.1.0-informational?style=flat" alt="Version 0.1.0">
  <img src="https://img.shields.io/badge/platform-Windows-blue?style=flat" alt="Platform: Windows">
  <img src="https://img.shields.io/badge/Rust-1.100-orange?style=flat" alt="Rust 1.100">
</p>

<p align="center"><img src="docs/images/hero.png" width="100%" alt="Four frames made with videogen: a title, moving shapes, a pixel-art knight and slime, and text over footage"></p>

<p align="center">
  <a href="#about">About</a> · <a href="#screenshots">Screenshots</a> · <a href="#features">Features</a> · <a href="#tech-stack">Tech Stack</a> · <a href="#architecture">Architecture</a> · <a href="#getting-started">Getting Started</a> · <a href="#usage">Usage</a>
</p>

---

## About

videogen turns a TOML scene file into an MP4 that lasts exactly as long as the file says. I built it so I can describe a video to Claude, get a scene file I can read and change, and render it on my own PC. It's the part of [yauto](../README.md) that makes the videos yauto uploads. It does for video what [spritegen](https://github.com/Jevoel16/spriteaigen-rust) does for sprites. Design choices are in [docs/decisions.md](docs/decisions.md).

## Screenshots

<details><summary><b>Screenshots</b></summary>

<table>
  <tr>
    <td width="50%" align="center"><b>Animated scenes</b><br><a href="docs/images/intro.png"><img src="docs/images/intro.png" width="100%" alt="The title videogen with a subtitle over a dark green background"></a></td>
    <td width="50%" align="center"><b>Pixel art</b><br><a href="docs/images/pixel.png"><img src="docs/images/pixel.png" width="100%" alt="A pixel-art knight facing a green slime on a grass floor"></a></td>
  </tr>
  <tr>
    <td width="50%" align="center"><b>Voice-over (vertical)</b><br><a href="docs/images/voice.png"><img src="docs/images/voice.png" width="100%" alt="A vertical frame showing 30 times 14 and 420"></a></td>
    <td width="50%" align="center"><b>Footage</b><br><a href="docs/images/footage.png"><img src="docs/images/footage.png" width="100%" alt="The text Frozen on its last frame over an orange clip"></a></td>
  </tr>
  <tr>
    <td width="50%" align="center"><b>Effects</b><br><a href="docs/images/effects.png"><img src="docs/images/effects.png" width="100%" alt="Glowing orange dots curving around the text 24 copies"></a></td>
    <td width="50%"></td>
  </tr>
</table>

</details>

## Features

- Exact length: the finished file is measured, and `--duration` stretches every scene to a new one
- Text, shapes and images that move along lines, curves and circles, with 8 transitions
- Text that types itself out, numbers that count up, and rings or trails made from one item
- Glow, shadow, blur and a camera that zooms, pans and turns
- Pixel art from spritegen specs or PNG sheets, always sharp
- Voice-over in English or Taglish with nine moods, from Gemini or offline voices, with music that gets quieter under it
- Any video clip as a scene, trimmed, looped or frozen to fit
- `check` names the scene, item and field of a mistake, and `frame` renders one moment to PNG

## Tech Stack

| Layer | Tools |
|---|---|
| Language | Rust 1.100.0 (edition 2024) |
| Scene file | serde 1.0.230, toml 1.2.3 |
| Drawing | tiny-skia 0.12.0, fontdue 0.9.5, png 0.18.1 |
| Encoding and decoding | FFmpeg 9.1, installed separately |
| Speech | Gemini TTS, Kokoro 82M, VoxCPM2 through llama.cpp, Windows System.Speech |
| Fonts | Montserrat and Silkscreen (OFL) |

## Architecture

```mermaid
flowchart LR
  File[scene.toml] --> Scene[scene.rs: parse and check]
  Scene --> Timeline[timeline.rs: whole frames]
  Timeline --> Render[render.rs: one frame at a time]
  Stage[stage.rs: text, shapes, sprites, camera] --> Render
  Anim[anim.rs: moves, paths, orbits] --> Stage
  Soft[soft.rs: glow, shadow, blur] --> Stage
  Clip[footage.rs: clips from disk] --> Stage
  Narrate[narrate.rs: Gemini, Kokoro, VoxCPM2] -->|voices folder| Voice[voice.rs: levels each mood]
  Voice --> Audio[audio.rs: exact sample count]
  Music[Music file] --> Audio
  Render -->|raw frames| FFmpeg
  Audio --> FFmpeg
  FFmpeg --> MP4 -->|ffprobe| Measure[Measured length]
```

## Getting Started

Needs Windows, Rust (`winget install Rustlang.Rustup`), the Visual Studio C++ Build Tools and FFmpeg.

```bash
winget install --id Gyan.FFmpeg --exact --source winget
git clone https://github.com/Jevoel16/yauto.git
cd yauto/video
cargo install --path .
videogen render examples/intro.toml -o intro.mp4
```

Open a new terminal after installing FFmpeg. If it's in a folder that isn't on PATH, set `VIDEOGEN_FFMPEG` to that folder.

Natural voices are optional. `narrate` uses the first one that's set up:

| Voice | Setup |
|---|---|
| Gemini, online | A free key saved as the user variable `GEMINI_API_KEY` |
| Kokoro, offline, English | `powershell -ExecutionPolicy Bypass -File scripts\setup-kokoro.ps1` (500 MB) |
| VoxCPM2, offline, also Taglish | the same with `setup-voxcpm2.ps1` (3.6 GB, needs a graphics card with 5 GB free) |

## Usage

```bash
videogen narrate story.toml          # makes the voice lines, once
videogen check  examples/voice.toml
videogen frame  examples/pixel.toml -o frame.png --at 2.5
videogen render examples/intro.toml -o intro.mp4
videogen render examples/intro.toml -o longer.mp4 --duration 24.5
videogen presets
videogen voices
```

A video is a whole number of frames, so 7.3 s works at 30 fps (219 frames) but not at 24 fps. videogen then names the two nearest lengths. The scene file format is in [docs/spec.md](docs/spec.md), [examples/effects.toml](examples/effects.toml) shows every effect, and [docs/footage-services.md](docs/footage-services.md) compares AI services that can make clips.

<details><summary><b>Scripts</b></summary>

| Task | Command |
|---|---|
| Run | `cargo run --release -- <command> <scene.toml>` |
| Build | `cargo build --release` |
| Test | `cargo test` |
| Test with FFmpeg and a Windows voice | `cargo test -- --ignored` |
| Lint | `cargo clippy --all-targets -- -D warnings` |
| Format | `cargo fmt` |

</details>

<p align="right"><a href="#top">Back to top</a></p>
