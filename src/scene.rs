//! Reads a scene file and turns it into a checked `Video`.

use crate::anim::{Ease, Move, Pose};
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
    pub voice: Option<Voice>,
    pub clip: Option<Clip>,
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
    /// Part of an installed voice's name. Empty takes the first one.
    pub name: String,
    pub rate: i32,
    pub volume: f32,
    pub start: f64,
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
    text: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    rate: i32,
    volume: Option<f64>,
    start: Option<Span>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawScene {
    name: Option<String>,
    duration: Option<Span>,
    transition: Option<RawTransition>,
    background: Option<Background>,
    voice: Option<RawVoice>,
    clip: Option<RawClip>,
    #[serde(default)]
    items: Vec<RawItem>,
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
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawMove {
    start: Option<Span>,
    end: Option<Span>,
    #[serde(default)]
    ease: Ease,
    to: RawPose,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPose {
    at: Option<[Length; 2]>,
    scale: Option<Scale>,
    rotate: Option<f64>,
    opacity: Option<f64>,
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
        let mut items = Vec::with_capacity(scene.items.len());
        for (n, item) in scene.items.into_iter().enumerate() {
            let label = format!("{}, item {} ({})", labels[i], n + 1, item.kind.name());
            items.push(check_item(item, label, raw.size, &clock, folder)?);
        }
        let black = Background {
            top: [0, 0, 0, 255],
            bottom: [0, 0, 0, 255],
        };
        let voice = scene.voice.map(|v| check_voice(v, &clock)).transpose();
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

fn check_voice(raw: RawVoice, clock: &Clock) -> Result<Voice, String> {
    if raw.text.trim().is_empty() {
        return Err("text: there is nothing to read".into());
    }
    if !(-10..=10).contains(&raw.rate) {
        return Err(format!(
            "rate: {} is out of range, use -10 (slow) to 10 (fast)",
            raw.rate
        ));
    }
    if raw.name.contains(['\n', '\r']) {
        return Err("name: it must be on one line".into());
    }
    Ok(Voice {
        start: clock.scaled(clock.time("start", raw.start, 0.0)?),
        volume: volume(raw.volume)?,
        text: raw.text,
        name: raw.name,
        rate: raw.rate,
    })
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
    let place = |at: [Length; 2]| [at[0].px(canvas.width), at[1].px(canvas.height)];
    let base = Pose {
        at: place(raw.at.unwrap_or([Length::Percent(50.0); 2])),
        scale: raw.scale.map_or([1.0, 1.0], |s| s.0),
        rotate: angle("rotate", raw.rotate).map_err(fail)?.unwrap_or(0.0),
        opacity: opacity("opacity", raw.opacity)
            .map_err(fail)?
            .unwrap_or(1.0),
    };

    let mut moves: Vec<Move> = Vec::with_capacity(raw.moves.len());
    for (i, m) in raw.moves.iter().enumerate() {
        let field = format!("move {}, ", i + 1);
        let (from, to) = clock.range(&field, m.start, m.end).map_err(fail)?;
        let from = clock.scaled(from);
        if moves.last().is_some_and(|last| from < last.end - 1e-6) {
            return Err(fail(format!(
                "{field}start: move {} hasn't finished yet. Put everything that changes at once in one `to`",
                i
            )));
        }
        moves.push(Move {
            start: from,
            end: clock.scaled(to),
            ease: m.ease,
            at: m.to.at.map(place),
            scale: m.to.scale.map(|s| s.0),
            rotate: angle(&format!("{field}to.rotate"), m.to.rotate).map_err(fail)?,
            opacity: opacity(&format!("{field}to.opacity"), m.to.opacity).map_err(fail)?,
        });
    }

    let kind = check_kind(&raw, canvas, folder).map_err(fail)?;
    if kind.is_pixel_art() {
        let turned = base.rotate != 0.0 || moves.iter().any(|m| m.rotate.is_some());
        let resized = raw.scale.is_some() || moves.iter().any(|m| m.scale.is_some());
        for (field, set, size) in [
            ("rotate", turned, "it has to stay upright"),
            ("scale", resized, "use pixel or font_size for its size"),
        ] {
            if set {
                return Err(fail(format!("{field}: this would blur pixel art, {size}")));
            }
        }
    }

    Ok(Item {
        kind,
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

fn check_kind(raw: &RawItem, canvas: Canvas, folder: &Path) -> Result<Kind, String> {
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
        assert_eq!(video.scenes[0].items[0].moves[0].at, Some([80.0, 90.0]));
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
