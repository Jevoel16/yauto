//! Reads a scene file and turns it into a checked `Video`.

use crate::anim::{Ease, Move, Pose, Route};
use crate::audio::{Track, sample_count};
use crate::timeline::{self, Slot, Span, Wanted};
use crate::transition::Transition;
use crate::values::{Background, Canvas, Colour, Length, Scale};
use serde::Deserialize;
use std::path::{Path, PathBuf};

const MAX_FPS: u32 = 120;

#[derive(Debug)]
pub struct Video {
    pub canvas: Canvas,
    pub fps: u32,
    pub frames: u64,
    pub scenes: Vec<Scene>,
    /// Sound from files. Speech is made later, by `voice::speak_all`.
    pub tracks: Vec<Track>,
}

#[derive(Debug)]
pub struct Scene {
    /// `scene 2 "title"`, used to start error messages.
    pub label: String,
    pub slot: Slot,
    pub transition: Transition,
    pub background: Background,
    pub items: Vec<Item>,
    /// `at` is the canvas point in the middle of the view, `scale` the zoom.
    pub camera: Camera,
    pub voice: Option<Voice>,
    pub clip: Option<Clip>,
}

#[derive(Debug)]
pub struct Camera {
    pub base: Pose,
    pub moves: Vec<Move>,
}

/// Footage behind the items. `skip` and `length` are seconds in the file.
#[derive(Debug)]
pub struct Clip {
    pub file: PathBuf,
    pub skip: f64,
    pub length: Option<f64>,
    pub short: Short,
    pub fit: Fit,
}

/// What to do when the clip is shorter than its scene.
#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Short {
    #[default]
    Freeze,
    Loop,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    /// Fills the canvas and cuts off what sticks out.
    #[default]
    Cover,
    /// Shows the whole clip with the background around it.
    Contain,
}

/// A line read aloud. `start` is in scene seconds.
#[derive(Debug, PartialEq)]
pub struct Voice {
    pub text: String,
    pub speaker: Speaker,
    pub volume: f32,
    pub start: f64,
}

/// Where the sound of a line comes from.
#[derive(Debug, PartialEq)]
pub enum Speaker {
    /// `name` is part of an installed voice's name. Empty takes the first one.
    Windows {
        name: String,
        rate: i32,
    },
    Recording(PathBuf),
    /// `saved` is where `videogen narrate` keeps the finished line.
    Kokoro {
        voice: String,
        speed: f64,
        saved: PathBuf,
    },
    /// `saved` is where `videogen narrate` keeps the finished line.
    Gemini {
        voice: String,
        style: String,
        saved: PathBuf,
    },
}

impl Speaker {
    /// The file `videogen narrate` makes, for voices that need it.
    pub fn saved(&self) -> Option<&Path> {
        match self {
            Speaker::Kokoro { saved, .. } | Speaker::Gemini { saved, .. } => Some(saved),
            Speaker::Windows { .. } | Speaker::Recording(_) => None,
        }
    }
}

#[derive(Debug)]
pub struct Item {
    /// `scene 2 "title", item 1 (text)`, used to start error messages.
    pub label: String,
    pub kind: Kind,
    /// Which point of the item sits on `at`: 0 to 1 across and down.
    pub anchor: [f32; 2],
    pub start: f64,
    pub end: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub base: Pose,
    pub moves: Vec<Move>,
    pub copies: Copies,
    /// How much the camera affects it: 0 not at all, 1 fully.
    pub depth: f32,
    /// Glow and shadow, drawn under the item.
    pub halos: Vec<Halo>,
    pub blur: f32,
}

/// The same item drawn several times, each one moved, turned and started a bit further.
#[derive(Debug, PartialEq)]
pub struct Copies {
    pub count: u32,
    pub step: [f32; 2],
    pub turn: f32,
    pub around: [f32; 2],
    pub delay: f64,
}

#[derive(Debug, PartialEq)]
pub struct Halo {
    pub blur: f32,
    pub offset: [f32; 2],
    pub colour: [u8; 4],
}

/// What changes the text itself while it's on screen.
#[derive(Debug, PartialEq)]
pub enum Live {
    Still,
    /// Appears one character at a time over this many seconds.
    Typing {
        seconds: f64,
        cursor: Option<[u8; 4]>,
    },
    Count(Count),
}

/// Replaces `{}` in the text. Times are scene seconds.
#[derive(Debug, PartialEq)]
pub struct Count {
    pub from: f64,
    pub to: f64,
    pub start: f64,
    pub end: f64,
    pub ease: Ease,
    pub decimals: usize,
    pub commas: bool,
}

impl Count {
    pub fn text(&self, template: &str, t: f64) -> String {
        let p = self
            .ease
            .apply(crate::anim::progress(self.start, self.end, t));
        let value = self.from + (self.to - self.from) * f64::from(p);
        let number = format!("{value:.*}", self.decimals);
        template.replace(
            "{}",
            &if self.commas {
                with_commas(&number)
            } else {
                number
            },
        )
    }
}

fn with_commas(number: &str) -> String {
    let whole = number.split('.').next().unwrap_or(number).len();
    let mut out = String::new();
    for (i, c) in number.chars().enumerate() {
        let left = whole.saturating_sub(i);
        if i > 0 && left > 0 && left % 3 == 0 && !out.ends_with('-') {
            out.push(',');
        }
        out.push(c);
    }
    out
}

#[derive(Debug)]
pub enum Kind {
    Text {
        text: String,
        font: Font,
        size: f32,
        colour: [u8; 4],
        align: Align,
        wrap: Option<f32>,
        live: Live,
    },
    Rect {
        size: [f32; 2],
        radius: f32,
        colour: [u8; 4],
    },
    Circle {
        radius: f32,
        colour: [u8; 4],
    },
    Image {
        file: PathBuf,
        width: Option<f32>,
    },
    Sprite {
        file: PathBuf,
        /// Canvas pixels per sprite pixel.
        pixel: u32,
        frame_size: Option<[u32; 2]>,
        /// Which frames to play, counted from 1. Empty plays all of them.
        frames: Vec<usize>,
        fps: Option<u32>,
        flip: bool,
        tile: [u32; 2],
    },
}

impl Kind {
    /// Pixel art has to stay on whole pixels, so it can't be scaled or turned.
    fn is_pixel_art(&self) -> bool {
        matches!(
            self,
            Kind::Sprite { .. }
                | Kind::Text {
                    font: Font::Pixel,
                    ..
                }
        )
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Font {
    Sans,
    Pixel,
    File(PathBuf),
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    Left,
    #[default]
    Center,
    Right,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Anchor {
    TopLeft,
    Top,
    TopRight,
    Left,
    #[default]
    Center,
    Right,
    BottomLeft,
    Bottom,
    BottomRight,
}

impl Anchor {
    fn share(self) -> [f32; 2] {
        match self {
            Anchor::TopLeft => [0.0, 0.0],
            Anchor::Top => [0.5, 0.0],
            Anchor::TopRight => [1.0, 0.0],
            Anchor::Left => [0.0, 0.5],
            Anchor::Center => [0.5, 0.5],
            Anchor::Right => [1.0, 0.5],
            Anchor::BottomLeft => [0.0, 1.0],
            Anchor::Bottom => [0.5, 1.0],
            Anchor::BottomRight => [1.0, 1.0],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum RawKind {
    Text,
    Rect,
    Circle,
    Image,
    Sprite,
}

impl RawKind {
    fn name(self) -> &'static str {
        match self {
            RawKind::Text => "text",
            RawKind::Rect => "rect",
            RawKind::Circle => "circle",
            RawKind::Image => "image",
            RawKind::Sprite => "sprite",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawVideo {
    size: Canvas,
    fps: u32,
    duration: Span,
    #[serde(default)]
    stretch: bool,
    background: Option<Background>,
    audio: Option<RawAudio>,
    #[serde(default)]
    narrator: RawNarrator,
    #[serde(default)]
    scenes: Vec<RawScene>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawAudio {
    file: String,
    start: Option<Span>,
    #[serde(rename = "loop")]
    looped: Option<bool>,
    volume: Option<f64>,
    fade_in: Option<Span>,
    fade_out: Option<Span>,
    duck: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawClip {
    file: String,
    start: Option<Span>,
    end: Option<Span>,
    #[serde(default)]
    short: Short,
    #[serde(default)]
    fit: Fit,
    volume: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawVoice {
    #[serde(default)]
    text: String,
    file: Option<String>,
    name: Option<String>,
    rate: Option<i32>,
    style: Option<String>,
    volume: Option<f64>,
    start: Option<Span>,
}

/// Who reads the lines that don't say so themselves.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawNarrator {
    #[serde(default)]
    service: Service,
    #[serde(default)]
    name: String,
    #[serde(default)]
    style: String,
}

#[derive(Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Service {
    #[default]
    Kokoro,
    Gemini,
    Windows,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawScene {
    name: Option<String>,
    duration: Option<Span>,
    transition: Option<RawTransition>,
    background: Option<Background>,
    camera: Option<RawCamera>,
    voice: Option<RawVoice>,
    clip: Option<RawClip>,
    #[serde(default)]
    items: Vec<RawItem>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawCamera {
    at: Option<[Length; 2]>,
    scale: Option<f64>,
    rotate: Option<f64>,
    #[serde(default)]
    moves: Vec<RawMove>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawCopies {
    count: u32,
    step: Option<[Length; 2]>,
    turn: Option<f64>,
    around: Option<[Length; 2]>,
    delay: Option<Span>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawHalo {
    blur: Option<f64>,
    offset: Option<[Length; 2]>,
    colour: Option<Colour>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawCount {
    #[serde(default)]
    from: f64,
    to: f64,
    start: Option<Span>,
    end: Option<Span>,
    #[serde(default)]
    ease: Ease,
    #[serde(default)]
    decimals: usize,
    #[serde(default)]
    commas: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawTransition {
    #[serde(rename = "type")]
    kind: Transition,
    duration: Span,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawItem {
    #[serde(rename = "type")]
    kind: RawKind,
    at: Option<[Length; 2]>,
    #[serde(default)]
    anchor: Anchor,
    start: Option<Span>,
    end: Option<Span>,
    fade_in: Option<Span>,
    fade_out: Option<Span>,
    opacity: Option<f64>,
    rotate: Option<f64>,
    scale: Option<Scale>,
    #[serde(default)]
    moves: Vec<RawMove>,
    colour: Option<Colour>,
    text: Option<String>,
    font: Option<String>,
    font_size: Option<Length>,
    align: Option<Align>,
    wrap: Option<Length>,
    size: Option<[Length; 2]>,
    radius: Option<Length>,
    file: Option<String>,
    width: Option<Length>,
    pixel: Option<u32>,
    frame_size: Option<[u32; 2]>,
    frames: Option<Vec<usize>>,
    fps: Option<u32>,
    flip: Option<bool>,
    tile: Option<[u32; 2]>,
    copies: Option<RawCopies>,
    depth: Option<f64>,
    glow: Option<RawHalo>,
    shadow: Option<RawHalo>,
    blur: Option<f64>,
    typing: Option<Span>,
    cursor: Option<Colour>,
    count: Option<RawCount>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawMove {
    start: Option<Span>,
    end: Option<Span>,
    #[serde(default)]
    ease: Ease,
    repeat: Option<u32>,
    #[serde(default)]
    yoyo: bool,
    to: RawPose,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPose {
    at: Option<[Length; 2]>,
    path: Option<Vec<[Length; 2]>>,
    orbit: Option<RawOrbit>,
    scale: Option<Scale>,
    rotate: Option<f64>,
    opacity: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawOrbit {
    around: [Length; 2],
    turns: f64,
}

pub fn load(path: &Path, duration: Option<Span>) -> Result<Video, String> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("couldn't read {}: {e}", path.display()))?;
    parse(&text, path.parent().unwrap_or(Path::new("")), duration)
}

/// `folder` is where relative file paths start. `duration` replaces the one in
/// the file and stretches the scenes to fit.
pub fn parse(text: &str, folder: &Path, duration: Option<Span>) -> Result<Video, String> {
    let raw: RawVideo = toml::from_str(text).map_err(|e| locate(text, &e))?;
    if !(1..=MAX_FPS).contains(&raw.fps) {
        return Err(format!(
            "fps: {} is out of range, use 1 to {MAX_FPS}",
            raw.fps
        ));
    }
    if raw.scenes.is_empty() {
        return Err("add at least one [[scenes]] entry".into());
    }
    let labels: Vec<String> = raw
        .scenes
        .iter()
        .enumerate()
        .map(|(i, scene)| match &scene.name {
            Some(name) => format!("scene {} \"{name}\"", i + 1),
            None => format!("scene {}", i + 1),
        })
        .collect();

    let frames = total_frames(duration.unwrap_or(raw.duration), raw.fps)?;
    let (slots, seconds) = lay_out(&raw, &labels, frames, duration.is_some())?;

    let mut tracks = Vec::new();
    if let Some(audio) = &raw.audio {
        let track = check_audio(audio, frames, raw.fps, folder);
        tracks.push(track.map_err(|e| format!("audio, {e}"))?);
    }

    let mut scenes = Vec::with_capacity(raw.scenes.len());
    for (i, scene) in raw.scenes.into_iter().enumerate() {
        let slot = slots[i];
        let clock = Clock {
            whole: "scene",
            fps: raw.fps,
            written: seconds[i],
            real: slot.frames as f64 / f64::from(raw.fps),
        };
        let camera = check_camera(scene.camera.unwrap_or_default(), raw.size, &clock);
        let camera = camera.map_err(|e| format!("{}, camera, {e}", labels[i]))?;
        let mut items = Vec::with_capacity(scene.items.len());
        for (n, item) in scene.items.into_iter().enumerate() {
            let label = format!("{}, item {} ({})", labels[i], n + 1, item.kind.name());
            let item = check_item(item, label, raw.size, &clock, folder)?;
            if item.kind.is_pixel_art() && item.depth > 0.0 && camera.distorts() {
                return Err(format!(
                    "{}, depth: a zooming or turning camera would blur pixel art. Set depth = 0 on it, or only move the camera",
                    item.label
                ));
            }
            items.push(item);
        }
        let black = Background {
            top: [0, 0, 0, 255],
            bottom: [0, 0, 0, 255],
        };
        let voice = scene
            .voice
            .map(|v| check_voice(v, &raw.narrator, &clock, folder))
            .transpose();
        let voice = voice.map_err(|e| format!("{}, voice, {e}", labels[i]))?;
        let fades = (
            slot.transition,
            slots.get(i + 1).map_or(0, |next| next.transition),
        );
        let clip = match scene.clip {
            Some(clip) => {
                let label = format!("{}, clip", labels[i]);
                let (clip, sound) = check_clip(clip, &label, slot, fades, raw.fps, folder)
                    .map_err(|e| format!("{label}, {e}"))?;
                tracks.extend(sound);
                Some(clip)
            }
            None => None,
        };
        scenes.push(Scene {
            label: labels[i].clone(),
            slot,
            transition: scene.transition.map_or(Transition::Fade, |t| t.kind),
            background: scene.background.or(raw.background).unwrap_or(black),
            items,
            camera,
            voice,
            clip,
        });
    }
    Ok(Video {
        canvas: raw.size,
        fps: raw.fps,
        frames,
        scenes,
        tracks,
    })
}

fn check_audio(raw: &RawAudio, frames: u64, fps: u32, folder: &Path) -> Result<Track, String> {
    let seconds = frames as f64 / f64::from(fps);
    let clock = Clock {
        whole: "video",
        fps,
        written: seconds,
        real: seconds,
    };
    let fade_in = clock.time("fade_in", raw.fade_in, 0.0)?;
    let fade_out = clock.time("fade_out", raw.fade_out, 0.0)?;
    Ok(Track {
        label: "audio".into(),
        file: folder.join(&raw.file),
        skip: raw.start.map_or(0.0, |s| s.seconds(fps)),
        length: None,
        looped: raw.looped.unwrap_or(true),
        volume: volume(raw.volume)?,
        duck: opacity("duck", raw.duck)?.unwrap_or(0.25),
        start: 0,
        end: sample_count(frames, fps),
        fade_in,
        fade_out,
    })
}

/// The clip, plus its own sound when `volume` is set.
fn check_clip(
    raw: RawClip,
    label: &str,
    slot: Slot,
    fades: (u64, u64),
    fps: u32,
    folder: &Path,
) -> Result<(Clip, Option<Track>), String> {
    let skip = raw.start.map_or(0.0, |s| s.seconds(fps));
    let length = raw.end.map(|end| end.seconds(fps) - skip);
    if length.is_some_and(|length| length <= 0.0) {
        return Err(format!("end: it must be after start, {} s", tidy(skip)));
    }
    let file = folder.join(raw.file);
    let volume = volume(Some(raw.volume.unwrap_or(0.0)))?;
    let track = (volume > 0.0).then(|| Track {
        label: label.into(),
        file: file.clone(),
        skip,
        length,
        looped: raw.short == Short::Loop,
        volume,
        duck: 0.25,
        start: sample_count(slot.start, fps),
        end: sample_count(slot.end(), fps),
        fade_in: fades.0 as f64 / f64::from(fps),
        fade_out: fades.1 as f64 / f64::from(fps),
    });
    Ok((
        Clip {
            file,
            skip,
            length,
            short: raw.short,
            fit: raw.fit,
        },
        track,
    ))
}

fn check_voice(
    raw: RawVoice,
    narrator: &RawNarrator,
    clock: &Clock,
    folder: &Path,
) -> Result<Voice, String> {
    let start = clock.scaled(clock.time("start", raw.start, 0.0)?);
    let volume = volume(raw.volume)?;
    if let Some(file) = &raw.file {
        for (field, set) in [
            ("name", raw.name.is_some()),
            ("rate", raw.rate.is_some()),
            ("style", raw.style.is_some()),
        ] {
            if set {
                return Err(format!("{field}: a recorded file is played as it is"));
            }
        }
        let speaker = Speaker::Recording(folder.join(file));
        return Ok(Voice {
            text: raw.text,
            speaker,
            volume,
            start,
        });
    }
    if raw.text.trim().is_empty() {
        return Err("text: there is nothing to read".into());
    }
    let name = raw.name.unwrap_or_else(|| narrator.name.clone());
    let style = raw.style.unwrap_or_else(|| narrator.style.clone());
    for (field, value) in [("name", &name), ("style", &style)] {
        if value.contains(['\n', '\r']) {
            return Err(format!("{field}: it must be on one line"));
        }
    }
    let rate = raw.rate.unwrap_or(0);
    if !(-10..=10).contains(&rate) {
        return Err(format!(
            "rate: {rate} is out of range, use -10 (slow) to 10 (fast)"
        ));
    }
    if narrator.service != Service::Gemini && !style.is_empty() {
        return Err(
            "style: only Gemini can change its mood. Set service = \"gemini\" in [narrator]".into(),
        );
    }
    let saved = |parts: &[&str]| {
        folder
            .join("voices")
            .join(format!("{}.wav", line_id(parts)))
    };
    let speaker = match narrator.service {
        Service::Kokoro => {
            let voice = kokoro_voice(&name)?;
            // A little quicker than Kokoro's own pace, which drags in a video.
            let speed = 1.1 * (1.0 + f64::from(rate) * 0.05);
            let saved = saved(&["kokoro", &voice, &rate.to_string(), &raw.text]);
            Speaker::Kokoro {
                voice,
                speed,
                saved,
            }
        }
        Service::Gemini => {
            if raw.rate.is_some() {
                return Err(
                    "rate: Gemini has none. Put the speed in style, such as \"fast\"".into(),
                );
            }
            let voice = if name.is_empty() { "Puck".into() } else { name };
            let saved = saved(&[&voice, &style, &raw.text]);
            Speaker::Gemini {
                voice,
                style,
                saved,
            }
        }
        Service::Windows => Speaker::Windows { name, rate },
    };
    Ok(Voice {
        text: raw.text,
        speaker,
        volume,
        start,
    })
}

/// The three house voices by first name, or any English voice by its full name such as `af_bella`.
fn kokoro_voice(name: &str) -> Result<String, String> {
    let full = match name.to_ascii_lowercase().as_str() {
        "" | "fenrir" => "am_fenrir".into(),
        "michael" => "am_michael".into(),
        "heart" => "af_heart".into(),
        other => other.to_owned(),
    };
    let english = ["af_", "am_", "bf_", "bm_"]
        .iter()
        .any(|start| full.starts_with(start));
    if english && full.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
        return Ok(full);
    }
    Err(format!(
        "name: \"{name}\" isn't a Kokoro voice. Use Fenrir, Michael, Heart or a full name like \"af_bella\""
    ))
}

/// A file name that changes when the voice, the style or the words change (64-bit FNV-1a).
fn line_id(parts: &[&str]) -> String {
    let bytes = parts.iter().flat_map(|part| part.bytes().chain([0]));
    let hash = bytes.fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
}

fn volume(value: Option<f64>) -> Result<f32, String> {
    match value.unwrap_or(1.0) {
        v if (0.0..=4.0).contains(&v) => Ok(v as f32),
        v => Err(format!(
            "volume: {v} is out of range, use 0 to 4 (1 leaves it as it is)"
        )),
    }
}

fn total_frames(duration: Span, fps: u32) -> Result<u64, String> {
    match duration.frames(fps).map_err(|e| format!("duration: {e}"))? {
        0 => Err("duration: a video needs at least one frame".into()),
        frames => Ok(frames),
    }
}

/// Slots for every scene, plus the length each scene was written for in seconds.
fn lay_out(
    raw: &RawVideo,
    labels: &[String],
    frames: u64,
    replaced: bool,
) -> Result<(Vec<Slot>, Vec<f64>), String> {
    let fps = f64::from(raw.fps);
    let mut wanted = Vec::with_capacity(raw.scenes.len());
    for (i, scene) in raw.scenes.iter().enumerate() {
        if i == 0 && scene.transition.is_some() {
            return Err(format!(
                "{}, transition: the first scene has nothing before it. Use fade_in on its items",
                labels[0]
            ));
        }
        let count = |field: &str, span: Span| -> Result<f64, String> {
            let frames = if raw.stretch {
                span.seconds(raw.fps) * fps
            } else {
                span.frames(raw.fps)
                    .map_err(|e| format!("{}, {field}: {e}", labels[i]))? as f64
            };
            if frames <= 0.0 {
                return Err(format!("{}, {field}: must be more than 0", labels[i]));
            }
            Ok(frames)
        };
        if raw.stretch && scene.duration.is_none() {
            return Err(format!(
                "{}, duration: every scene needs one with stretch = true",
                labels[i]
            ));
        }
        wanted.push(Wanted {
            frames: scene.duration.map(|d| count("duration", d)).transpose()?,
            transition: match &scene.transition {
                Some(t) => count("transition.duration", t.duration)?,
                None => 0.0,
            },
        });
    }
    let seconds = |slots: &[Slot]| {
        slots
            .iter()
            .map(|s| s.frames as f64 / fps)
            .collect::<Vec<_>>()
    };

    if raw.stretch {
        let lengths: Vec<(f64, f64)> = wanted
            .iter()
            .map(|w| (w.frames.unwrap_or(0.0), w.transition))
            .collect();
        let written = lengths.iter().map(|l| l.0 / fps).collect();
        return Ok((timeline::stretch(frames, &lengths)?, written));
    }
    let own = total_frames(raw.duration, raw.fps)?;
    let slots = timeline::place(own, &wanted, raw.fps)?;
    let written = seconds(&slots);
    if !replaced {
        return Ok((slots, written));
    }
    let lengths: Vec<(f64, f64)> = slots
        .iter()
        .map(|s| (s.frames as f64, s.transition as f64))
        .collect();
    Ok((timeline::stretch(frames, &lengths)?, written))
}

/// Converts times written for one scene length to the length it really got.
struct Clock {
    /// What the times belong to, for error messages.
    whole: &'static str,
    fps: u32,
    written: f64,
    real: f64,
}

impl Clock {
    fn time(&self, field: &str, span: Option<Span>, default: f64) -> Result<f64, String> {
        let seconds = span.map_or(default, |s| s.seconds(self.fps));
        if seconds > self.written + 1e-6 {
            return Err(format!(
                "{field}: {} s is past the end of the {}, which is {} s long",
                tidy(seconds),
                self.whole,
                tidy(self.written)
            ));
        }
        Ok(seconds)
    }

    fn range(
        &self,
        field: &str,
        start: Option<Span>,
        end: Option<Span>,
    ) -> Result<(f64, f64), String> {
        let from = self.time(&format!("{field}start"), start, 0.0)?;
        let to = self.time(&format!("{field}end"), end, self.written)?;
        if from >= to {
            return Err(format!(
                "{field}end: {} s isn't after its start, {} s",
                tidy(to),
                tidy(from)
            ));
        }
        Ok((from, to))
    }

    fn scaled(&self, seconds: f64) -> f64 {
        seconds * self.real / self.written
    }
}

pub fn tidy(seconds: f64) -> f64 {
    (seconds * 1e6).round() / 1e6
}

fn check_item(
    raw: RawItem,
    label: String,
    canvas: Canvas,
    clock: &Clock,
    folder: &Path,
) -> Result<Item, String> {
    let fail = |message: String| format!("{label}, {message}");
    let (start, end) = clock.range("", raw.start, raw.end).map_err(fail)?;
    let fade_in = clock.time("fade_in", raw.fade_in, 0.0).map_err(fail)?;
    let fade_out = clock.time("fade_out", raw.fade_out, 0.0).map_err(fail)?;
    if fade_in + fade_out > end - start + 1e-6 {
        return Err(fail(format!(
            "fade_out: the fades take {} s but the item shows for {} s",
            tidy(fade_in + fade_out),
            tidy(end - start)
        )));
    }
    let base = Pose {
        at: place(raw.at.unwrap_or([Length::Percent(50.0); 2]), canvas),
        scale: raw.scale.map_or([1.0, 1.0], |s| s.0),
        rotate: angle("rotate", raw.rotate).map_err(fail)?.unwrap_or(0.0),
        opacity: opacity("opacity", raw.opacity)
            .map_err(fail)?
            .unwrap_or(1.0),
    };
    let moves = check_moves(&raw.moves, canvas, clock).map_err(fail)?;

    let kind = check_kind(&raw, canvas, clock, folder).map_err(fail)?;
    if kind.is_pixel_art() {
        let turned = base.rotate != 0.0 || moves.iter().any(|m| m.rotate.is_some());
        let resized = raw.scale.is_some() || moves.iter().any(|m| m.scale.is_some());
        let copies = raw.copies.as_ref().is_some_and(|c| c.turn.is_some());
        for (field, set, size) in [
            ("blur", raw.blur.is_some(), "leave it out"),
            ("copies.turn", copies, "use copies.step"),
            ("rotate", turned, "it has to stay upright"),
            ("scale", resized, "use pixel or font_size for its size"),
        ] {
            if set {
                return Err(fail(format!("{field}: this would blur pixel art, {size}")));
            }
        }
    }

    let limit = |field: &str, value: Option<f64>, default: f64, max: f64| match value {
        Some(v) if !(0.0..=max).contains(&v) => Err(fail(format!(
            "{field}: {v} is out of range, use 0 to {max}"
        ))),
        other => Ok(other.unwrap_or(default) as f32),
    };
    let mut halos = Vec::new();
    let own = raw.colour.map_or([255; 4], |c| c.0);
    for (field, halo, blur, offset, colour) in [
        ("shadow", &raw.shadow, 30.0, 14.0, [0, 0, 0, 110]),
        ("glow", &raw.glow, 40.0, 0.0, own),
    ] {
        if let Some(halo) = halo {
            halos.push(Halo {
                blur: limit(&format!("{field}.blur"), halo.blur, blur, 300.0)?,
                offset: halo.offset.map_or([0.0, offset], |o| place(o, canvas)),
                colour: halo.colour.map_or(colour, |c| c.0),
            });
        }
    }
    let blur = limit("blur", raw.blur, 0.0, 300.0)?;
    let live = matches!(&kind, Kind::Text { live, .. } if *live != Live::Still);
    if live && (blur > 0.0 || !halos.is_empty()) {
        return Err(fail(
            "typing and count can't be combined with glow, shadow or blur".into(),
        ));
    }
    let copies = match &raw.copies {
        Some(c) if !(1..=1000).contains(&c.count) => {
            return Err(fail(format!(
                "copies.count: {} is out of range, use 1 to 1000",
                c.count
            )));
        }
        Some(c) => Copies {
            count: c.count,
            step: c.step.map_or([0.0, 0.0], |step| place(step, canvas)),
            turn: angle("copies.turn", c.turn).map_err(fail)?.unwrap_or(0.0),
            around: place(c.around.unwrap_or([Length::Percent(50.0); 2]), canvas),
            delay: clock.scaled(clock.time("copies.delay", c.delay, 0.0).map_err(fail)?),
        },
        None => Copies {
            count: 1,
            step: [0.0; 2],
            turn: 0.0,
            around: [0.0; 2],
            delay: 0.0,
        },
    };

    Ok(Item {
        kind,
        copies,
        halos,
        blur,
        depth: limit("depth", raw.depth, 1.0, 4.0)?,
        anchor: raw.anchor.share(),
        start: clock.scaled(start),
        end: clock.scaled(end),
        fade_in: clock.scaled(fade_in),
        fade_out: clock.scaled(fade_out),
        base,
        moves,
        label,
    })
}

fn place(at: [Length; 2], canvas: Canvas) -> [f32; 2] {
    [at[0].px(canvas.width), at[1].px(canvas.height)]
}

fn check_moves(raw: &[RawMove], canvas: Canvas, clock: &Clock) -> Result<Vec<Move>, String> {
    let mut moves: Vec<Move> = Vec::with_capacity(raw.len());
    // When each property is free again, with the move that uses it until then.
    let mut busy = [
        ("at", 0.0, 0),
        ("scale", 0.0, 0),
        ("rotate", 0.0, 0),
        ("opacity", 0.0, 0),
    ];
    for (i, m) in raw.iter().enumerate() {
        let field = format!("move {}, ", i + 1);
        let (from, to) = clock.range(&field, m.start, m.end)?;
        let route = match (m.to.at, &m.to.path, &m.to.orbit) {
            (None, None, None) => None,
            (Some(at), None, None) => Some(Route::Straight(place(at, canvas))),
            (None, Some(points), None) if !points.is_empty() => Some(Route::Path(
                points.iter().map(|at| place(*at, canvas)).collect(),
            )),
            (None, Some(_), None) => {
                return Err(format!("{field}to.path: it needs at least one point"));
            }
            (None, None, Some(orbit)) => Some(Route::Orbit {
                around: place(orbit.around, canvas),
                turns: angle(&format!("{field}to.orbit.turns"), Some(orbit.turns))?.unwrap_or(0.0),
            }),
            _ => return Err(format!("{field}to: use only one of at, path and orbit")),
        };
        let repeat = m.repeat.unwrap_or(1);
        if !(1..=10_000).contains(&repeat) {
            return Err(format!(
                "{field}repeat: {repeat} is out of range, use 1 to 10000"
            ));
        }
        let next = Move {
            start: clock.scaled(from),
            end: clock.scaled(to),
            ease: m.ease,
            repeat,
            yoyo: m.yoyo,
            at: route,
            scale: m.to.scale.map(|s| s.0),
            rotate: angle(&format!("{field}to.rotate"), m.to.rotate)?,
            opacity: opacity(&format!("{field}to.opacity"), m.to.opacity)?,
        };
        let changes = [
            next.at.is_some(),
            next.scale.is_some(),
            next.rotate.is_some(),
            next.opacity.is_some(),
        ];
        for ((property, until, by), _) in busy.iter_mut().zip(changes).filter(|(_, set)| *set) {
            if next.start < *until - 1e-6 {
                return Err(format!(
                    "{field}start: move {by} is still changing {property}"
                ));
            }
            (*until, *by) = (next.end, i + 1);
        }
        moves.push(next);
    }
    Ok(moves)
}

fn check_camera(raw: RawCamera, canvas: Canvas, clock: &Clock) -> Result<Camera, String> {
    let zoom = raw.scale.unwrap_or(1.0);
    if !(0.05..=20.0).contains(&zoom) {
        return Err(format!("scale: {zoom} is out of range, use 0.05 to 20"));
    }
    let moves = check_moves(&raw.moves, canvas, clock)?;
    if let Some(i) = moves.iter().position(|m| m.opacity.is_some()) {
        return Err(format!("move {}, to.opacity: a camera has none", i + 1));
    }
    Ok(Camera {
        base: Pose {
            at: place(raw.at.unwrap_or([Length::Percent(50.0); 2]), canvas),
            scale: [zoom as f32; 2],
            rotate: angle("rotate", raw.rotate)?.unwrap_or(0.0),
            opacity: 1.0,
        },
        moves,
    })
}

impl Camera {
    /// True when it zooms or turns, instead of only moving.
    fn distorts(&self) -> bool {
        let changes = |m: &Move| m.scale.is_some() || m.rotate.is_some();
        self.base.scale != [1.0, 1.0] || self.base.rotate != 0.0 || self.moves.iter().any(changes)
    }
}

fn check_live(raw: &RawItem, text: &str, clock: &Clock) -> Result<Live, String> {
    match (raw.typing, &raw.count) {
        (Some(_), Some(_)) => Err("count: it can't be combined with typing".into()),
        (Some(span), None) => Ok(Live::Typing {
            seconds: clock.scaled(clock.time("typing", Some(span), 0.0)?),
            cursor: raw.cursor.map(|c| c.0),
        }),
        (None, _) if raw.cursor.is_some() => Err("cursor: it needs typing".into()),
        (None, None) => Ok(Live::Still),
        (None, Some(count)) => {
            if !text.contains("{}") {
                return Err("text: put {} where the counting number goes".into());
            }
            if !(count.from.abs() < 1e12 && count.to.abs() < 1e12) || count.decimals > 6 {
                return Err("count: use numbers under a trillion and up to 6 decimals".into());
            }
            let (start, end) = clock.range("count.", count.start, count.end)?;
            Ok(Live::Count(Count {
                from: count.from,
                to: count.to,
                start: clock.scaled(start),
                end: clock.scaled(end),
                ease: count.ease,
                decimals: count.decimals,
                commas: count.commas,
            }))
        }
    }
}

fn angle(field: &str, degrees: Option<f64>) -> Result<Option<f32>, String> {
    match degrees {
        Some(d) if d.is_nan() || d.abs() > 1e6 => {
            Err(format!("{field}: {d} isn't an angle in degrees"))
        }
        other => Ok(other.map(|d| d as f32)),
    }
}

fn opacity(field: &str, value: Option<f64>) -> Result<Option<f32>, String> {
    match value {
        Some(v) if !(0.0..=1.0).contains(&v) => {
            Err(format!("{field}: {v} is out of range, use 0 to 1"))
        }
        other => Ok(other.map(|v| v as f32)),
    }
}

fn check_kind(raw: &RawItem, canvas: Canvas, clock: &Clock, folder: &Path) -> Result<Kind, String> {
    use RawKind::*;
    let used: &[(&str, bool, &[RawKind])] = &[
        ("colour", raw.colour.is_some(), &[Text, Rect, Circle]),
        ("text", raw.text.is_some(), &[Text]),
        ("font", raw.font.is_some(), &[Text]),
        ("font_size", raw.font_size.is_some(), &[Text]),
        ("align", raw.align.is_some(), &[Text]),
        ("wrap", raw.wrap.is_some(), &[Text]),
        ("size", raw.size.is_some(), &[Rect]),
        ("radius", raw.radius.is_some(), &[Rect, Circle]),
        ("file", raw.file.is_some(), &[Image, Sprite]),
        ("width", raw.width.is_some(), &[Image]),
        ("pixel", raw.pixel.is_some(), &[Sprite]),
        ("frame_size", raw.frame_size.is_some(), &[Sprite]),
        ("frames", raw.frames.is_some(), &[Sprite]),
        ("fps", raw.fps.is_some(), &[Sprite]),
        ("flip", raw.flip.is_some(), &[Sprite]),
        ("tile", raw.tile.is_some(), &[Sprite]),
        ("typing", raw.typing.is_some(), &[Text]),
        ("cursor", raw.cursor.is_some(), &[Text]),
        ("count", raw.count.is_some(), &[Text]),
    ];
    for (field, set, kinds) in used {
        if *set && !kinds.contains(&raw.kind) {
            return Err(format!(
                "{field}: a {} item doesn't use this field",
                raw.kind.name()
            ));
        }
    }

    let need = |field: &str| format!("{field}: a {} item needs this field", raw.kind.name());
    let positive = |field: &str, px: f32| match px {
        px if px > 0.0 && px <= 20_000.0 => Ok(px),
        px => Err(format!(
            "{field}: {px} px is out of range, use more than 0 up to 20000"
        )),
    };
    let colour = raw.colour.map_or([255; 4], |c| c.0);
    match raw.kind {
        Text => {
            let text = raw.text.clone().ok_or_else(|| need("text"))?;
            if text.trim().is_empty() {
                return Err("text: there is nothing to show".into());
            }
            Ok(Kind::Text {
                live: check_live(raw, &text, clock)?,
                text,
                font: match raw.font.as_deref() {
                    None | Some("sans") => Font::Sans,
                    Some("pixel") => Font::Pixel,
                    Some(file) => Font::File(folder.join(file)),
                },
                size: match raw
                    .font_size
                    .unwrap_or(Length::Percent(8.0))
                    .px(canvas.height)
                {
                    px if (4.0..=1000.0).contains(&px) => px,
                    px => return Err(format!("font_size: {px} px is out of range, use 4 to 1000")),
                },
                colour,
                align: raw.align.unwrap_or_default(),
                wrap: raw
                    .wrap
                    .map(|w| positive("wrap", w.px(canvas.width)))
                    .transpose()?,
            })
        }
        Rect => {
            let [w, h] = raw.size.ok_or_else(|| need("size"))?;
            Ok(Kind::Rect {
                size: [
                    positive("size", w.px(canvas.width))?,
                    positive("size", h.px(canvas.height))?,
                ],
                radius: raw.radius.map_or(0.0, |r| r.px(canvas.height)).max(0.0),
                colour,
            })
        }
        Circle => Ok(Kind::Circle {
            radius: positive(
                "radius",
                raw.radius.ok_or_else(|| need("radius"))?.px(canvas.height),
            )?,
            colour,
        }),
        Image => Ok(Kind::Image {
            file: folder.join(raw.file.as_ref().ok_or_else(|| need("file"))?),
            width: raw
                .width
                .map(|w| positive("width", w.px(canvas.width)))
                .transpose()?,
        }),
        Sprite => {
            let between = |field: &str, value: u32, max: u32| match value {
                v if (1..=max).contains(&v) => Ok(v),
                v => Err(format!("{field}: {v} is out of range, use 1 to {max}")),
            };
            let [across, down] = raw.tile.unwrap_or([1, 1]);
            Ok(Kind::Sprite {
                file: folder.join(raw.file.as_ref().ok_or_else(|| need("file"))?),
                pixel: between("pixel", raw.pixel.unwrap_or(8), 256)?,
                frame_size: raw.frame_size,
                frames: raw.frames.clone().unwrap_or_default(),
                fps: raw.fps.map(|fps| between("fps", fps, 120)).transpose()?,
                flip: raw.flip.unwrap_or(false),
                tile: [between("tile", across, 512)?, between("tile", down, 512)?],
            })
        }
    }
}

/// Puts the scene and item number in front of a TOML error, which only knows the line.
fn locate(text: &str, error: &toml::de::Error) -> String {
    let message = error.to_string().trim_end().to_owned();
    let Some(before) = error.span().and_then(|span| text.get(..span.start)) else {
        return message;
    };
    let mut scene = 0;
    let mut item = 0;
    let mut part = String::new();
    // The error may start on the header itself, so its whole line counts.
    let line_end = text[before.len()..]
        .find('\n')
        .map_or(text.len(), |n| before.len() + n);
    for line in text[..line_end].lines().map(str::trim) {
        if line.starts_with("[[scenes]]") {
            (scene, item) = (scene + 1, 0);
            part = format!("scene {scene}: ");
        } else if line.starts_with("[[scenes.items]]") {
            item += 1;
            part = format!("scene {scene}, item {item}: ");
        } else if let Some(name) = line.strip_prefix("[scenes.") {
            part = format!(
                "scene {scene}, {}: ",
                name.split(']').next().unwrap_or(name)
            );
        }
    }
    part + &message
}

#[cfg(test)]
mod tests {
    use super::*;

    const TWO: &str = r##"
size = "320x180"
fps = 30
duration = 3.5

[[scenes]]
name = "one"
duration = 2

[[scenes.items]]
type = "text"
text = "Hello"
end = 1.5
moves = [{ start = 0.5, end = 1, to = { at = ["25%", 90] } }]

[[scenes]]
name = "two"
duration = 2
transition = { type = "fade", duration = 0.5 }

[[scenes.items]]
type = "rect"
size = ["50%", 20]
"##;

    fn read(text: &str) -> Result<Video, String> {
        parse(text, Path::new("clips"), None)
    }

    fn error(from: &str, to: &str) -> String {
        assert!(TWO.contains(from), "{from}");
        read(&TWO.replacen(from, to, 1)).unwrap_err()
    }

    #[test]
    fn reads_scenes_with_an_overlapping_transition() {
        let video = read(TWO).unwrap();
        assert_eq!(video.frames, 105);
        assert_eq!(
            video.scenes[1].slot,
            Slot {
                start: 45,
                frames: 60,
                transition: 15
            }
        );
        assert_eq!(
            video.scenes[0].items[0].moves[0].at,
            Some(Route::Straight([80.0, 90.0]))
        );
        let Kind::Rect { size, .. } = video.scenes[1].items[0].kind else {
            panic!()
        };
        assert_eq!(size, [160.0, 20.0]);
    }

    #[test]
    fn a_new_duration_stretches_scenes_and_item_times() {
        let video = parse(TWO, Path::new(""), Some(Span::Seconds(7.0))).unwrap();
        assert_eq!(video.frames, 210);
        assert_eq!(
            video.scenes[1].slot,
            Slot {
                start: 90,
                frames: 120,
                transition: 30
            }
        );
        let item = &video.scenes[0].items[0];
        assert_eq!(
            (item.end, item.moves[0].start, item.moves[0].end),
            (3.0, 1.0, 2.0)
        );
    }

    #[test]
    fn stretch_treats_scene_lengths_as_proportions() {
        let text = TWO.replace("duration = 3.5", "duration = 1.7\nstretch = true");
        let video = read(&text).unwrap();
        assert_eq!(video.frames, 51);
        assert_eq!(video.scenes[1].slot.end(), 51);
    }

    #[test]
    fn errors_name_the_scene_item_and_field() {
        assert_eq!(
            error("end = 1.5", "end = 2.5"),
            "scene 1 \"one\", item 1 (text), end: 2.5 s is past the end of the scene, which is 2 s long"
        );
        assert_eq!(
            error("text = \"Hello\"", "text = \"Hello\"\nradius = 4"),
            "scene 1 \"one\", item 1 (text), radius: a text item doesn't use this field"
        );
        assert_eq!(
            error("size = [\"50%\", 20]", ""),
            "scene 2 \"two\", item 1 (rect), size: a rect item needs this field"
        );
        assert_eq!(
            error("end = 1, to", "end = 0.2, to"),
            "scene 1 \"one\", item 1 (text), move 1, end: 0.2 s isn't after its start, 0.5 s"
        );
        let err = error("duration = 0.5 }", "duration = 0.51 }");
        assert!(
            err.starts_with("scene 2 \"two\", transition.duration: 0.51 s is 15.3 frames"),
            "{err}"
        );
    }

    #[test]
    fn toml_errors_get_a_scene_and_a_line() {
        let err = error("size = [\"50%\", 20]", "size = [\"half\", 20]");
        assert!(
            err.starts_with("scene 2, item 1: TOML parse error at line 23"),
            "{err}"
        );
        assert!(err.contains("\"half\" isn't a length"), "{err}");
        let err = error("name = \"two\"", "nam = \"two\"");
        assert!(
            err.starts_with("scene 2: ") && err.contains("unknown field `nam`"),
            "{err}"
        );
        assert!(error("size = \"320x180\"", "size = \"big\"").starts_with("TOML parse error"));
    }

    #[test]
    fn reads_audio_and_voice() {
        let audio =
            "[audio]\nfile = \"song.mp3\"\nstart = 2\nfade_out = 1.5\n[[scenes]]\nname = \"one\"";
        let voice = "[scenes.voice]\ntext = \"Hi\"\nstart = 0.5\n[[scenes]]\nname = \"two\"";
        let text = TWO
            .replace("[[scenes]]\nname = \"one\"", audio)
            .replace("[[scenes]]\nname = \"two\"", voice);
        let video = parse(&text, Path::new("clips"), Some(Span::Seconds(7.0))).unwrap();
        let track = &video.tracks[0];
        assert_eq!(
            (track.end, track.skip, track.fade_out, track.looped),
            (336_000, 2.0, 1.5, true)
        );
        assert_eq!(video.scenes[0].voice.as_ref().unwrap().start, 1.0);
        let err = read(&text.replace("fade_out = 1.5", "fade_out = 4")).unwrap_err();
        assert_eq!(
            err,
            "audio, fade_out: 4 s is past the end of the video, which is 3.5 s long"
        );
        let err = read(&text.replace("start = 0.5\n[[", "speed = 1\n[[")).unwrap_err();
        assert!(err.starts_with("scene 1, voice: TOML parse error"), "{err}");
        let err = read(&text.replace("start = 0.5\n[[", "rate = 11\n[[")).unwrap_err();
        assert!(err.starts_with("scene 1 \"one\", voice, rate: 11"), "{err}");
    }

    #[test]
    fn the_narrator_reads_lines_that_name_no_one() {
        let narrator = "[narrator]\nservice = \"gemini\"\nname = \"Fenrir\"\nstyle = \"excited\"\n[[scenes]]\nname = \"one\"";
        let voices = |line: &str| {
            let text = TWO.replace("[[scenes]]\nname = \"one\"", narrator);
            let voice = format!("name = \"two\"\nvoice = {{ {line} }}");
            Ok::<_, String>(
                read(&text.replace("name = \"two\"", &voice))?
                    .scenes
                    .remove(1)
                    .voice
                    .unwrap(),
            )
        };
        let Speaker::Gemini {
            voice,
            style,
            saved,
        } = voices("text = \"Hi\"").unwrap().speaker
        else {
            panic!()
        };
        assert_eq!((voice.as_str(), style.as_str()), ("Fenrir", "excited"));
        assert!(saved.starts_with("clips/voices"));
        let Speaker::Gemini { saved: other, .. } = voices("text = \"Ho\"").unwrap().speaker else {
            panic!()
        };
        assert_ne!(saved, other);
        let own = voices("file = \"me.wav\"").unwrap().speaker;
        assert_eq!(own, Speaker::Recording("clips/me.wav".into()));
        assert!(
            voices("text = \"Hi\", rate = 2")
                .unwrap_err()
                .contains("rate: Gemini has none")
        );
        assert!(
            voices("file = \"me.wav\", rate = 2")
                .unwrap_err()
                .contains("played as it is")
        );
        let err = read(&TWO.replace(
            "name = \"two\"",
            "name = \"two\"\nvoice = { text = \"Hi\", style = \"sad\" }",
        ));
        assert!(
            err.unwrap_err()
                .contains("style: only Gemini can change its mood")
        );
    }

    #[test]
    fn kokoro_reads_when_no_narrator_is_set() {
        let speaker = |line: &str| {
            let voice = format!("name = \"two\"\nvoice = {{ text = \"Hi\"{line} }}");
            Ok::<_, String>(
                read(&TWO.replace("name = \"two\"", &voice))?
                    .scenes
                    .remove(1)
                    .voice
                    .unwrap()
                    .speaker,
            )
        };
        let voice = |line: &str| match speaker(line).unwrap() {
            Speaker::Kokoro { voice, speed, .. } => (voice, speed),
            other => panic!("{other:?}"),
        };
        assert_eq!(voice(""), ("am_fenrir".into(), 1.1));
        assert_eq!(voice(", name = \"Michael\"").0, "am_michael");
        assert_eq!(voice(", name = \"heart\"").0, "af_heart");
        assert_eq!(voice(", name = \"bf_emma\"").0, "bf_emma");
        assert!(voice(", rate = 4").1 > 1.3);
        assert!(
            speaker(", name = \"Zira\"")
                .unwrap_err()
                .contains("isn't a Kokoro voice")
        );
        assert!(speaker(", rate = 11").unwrap_err().contains("rate: 11"));
    }

    #[test]
    fn clip_sound_is_placed_on_its_scene() {
        let clip = "name = \"two\"\nclip = { file = \"a.mp4\", start = 1, end = 3, volume = 0.5 }";
        let text = TWO.replace("name = \"two\"", clip);
        let video = read(&text).unwrap();
        assert_eq!(video.scenes[1].clip.as_ref().unwrap().length, Some(2.0));
        let track = &video.tracks[0];
        assert_eq!(
            (track.start, track.end, track.fade_in),
            (72_000, 168_000, 0.5)
        );
        assert!(
            read(&text.replace(", volume = 0.5", ""))
                .unwrap()
                .tracks
                .is_empty()
        );
        let err = read(&text.replace("end = 3", "end = 1")).unwrap_err();
        assert_eq!(
            err,
            "scene 2 \"two\", clip, end: it must be after start, 1 s"
        );
    }

    #[test]
    fn moves_may_overlap_only_on_different_properties() {
        let moves = |second: &str| {
            let old = "moves = [{ start = 0.5, end = 1, to = { at = [\"25%\", 90] } }]";
            let new = format!(
                "moves = [{{ end = 1, to = {{ at = [1, 1] }} }}, {{ start = 0.5, end = 1.5, to = {{ {second} }} }}]"
            );
            assert!(TWO.contains(old));
            read(&TWO.replace(old, &new))
        };
        assert!(moves("scale = 2").is_ok());
        let err = moves("orbit = { around = [0, 0], turns = 1 }").unwrap_err();
        assert_eq!(
            err,
            "scene 1 \"one\", item 1 (text), move 2, start: move 1 is still changing at"
        );
        assert!(
            moves("at = [1, 1], path = [[2, 2]]")
                .unwrap_err()
                .contains("only one of at, path and orbit")
        );
    }

    #[test]
    fn effects_are_checked() {
        let with = |line: &str| read(&TWO.replace("end = 1.5\n", &format!("end = 1.5\n{line}\n")));
        assert!(with("typing = 1\ncursor = \"#ffffff\"").is_ok());
        assert!(
            with("cursor = \"#ffffff\"")
                .unwrap_err()
                .ends_with("cursor: it needs typing")
        );
        assert!(
            with("count = { to = 5 }")
                .unwrap_err()
                .contains("put {} where")
        );
        assert!(
            with("typing = 1\nglow = {}")
                .unwrap_err()
                .contains("can't be combined with glow")
        );
        assert!(
            with("copies = { count = 0 }")
                .unwrap_err()
                .contains("copies.count: 0")
        );
        assert!(
            with("font = \"pixel\"\nblur = 4")
                .unwrap_err()
                .contains("blur: this would blur")
        );
        let zoom = TWO.replace("name = \"one\"", "name = \"one\"\ncamera = { scale = 1.5 }");
        assert!(read(&zoom).is_ok());
        let err = read(&zoom.replace("end = 1.5\n", "end = 1.5\nfont = \"pixel\"\n")).unwrap_err();
        assert!(err.contains("item 1 (text), depth: a zooming"), "{err}");
    }

    #[test]
    fn counters_format_their_number() {
        let count = Count {
            from: 0.0,
            to: 1_234_567.0,
            start: 0.0,
            end: 2.0,
            ease: Ease::Linear,
            decimals: 0,
            commas: true,
        };
        assert_eq!(count.text("{} frames", 2.0), "1,234,567 frames");
        assert_eq!(
            [
                with_commas("-100"),
                with_commas("-1000.25"),
                with_commas("999")
            ],
            ["-100", "-1,000.25", "999"]
        );
    }

    #[test]
    fn rejects_impossible_videos() {
        assert!(
            error("duration = 3.5", "duration = 3.51").starts_with("duration: 3.51 s is 105.3")
        );
        assert!(
            error("duration = 3.5", "duration = 4").contains("the scenes add up to 105 frames")
        );
        assert!(error("duration = 3.5", "duration = 0").contains("at least one frame"));
        assert!(error("fps = 30", "fps = 0").starts_with("fps: 0"));
        assert!(
            error(
                "name = \"one\"",
                "transition = { type = \"fade\", duration = 1 }"
            )
            .contains("nothing before it")
        );
        assert!(
            read("size = \"320x180\"\nfps = 30\nduration = 1")
                .unwrap_err()
                .contains("[[scenes]]")
        );
        let sprite = "type = \"sprite\"\nfile = \"a.png\"\nscale = 1.5";
        let err = error("type = \"rect\"\nsize = [\"50%\", 20]", sprite);
        assert!(
            err.ends_with("scale: this would blur pixel art, use pixel or font_size for its size"),
            "{err}"
        );
        assert!(error("end = 1.5", "opacity = nan").contains("opacity: NaN is out of range"));
    }
}
