use serde::de::{Deserialize, Deserializer, Error as _};

// 0.0001 of a frame forgives decimals such as 7.291667 for 175 frames at 24 fps.
const WHOLE: f64 = 1e-4;
pub const MAX_SECONDS: f64 = 24.0 * 60.0 * 60.0;

/// A length written as seconds (`7.3`) or as frames (`"219f"`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Span {
    Seconds(f64),
    Frames(u64),
}

impl Span {
    pub fn parse(text: &str) -> Result<Span, String> {
        let bad =
            || format!("\"{text}\" isn't a length. Use seconds like 7.5 or frames like \"225f\"");
        let span = match text.strip_suffix('f') {
            Some(frames) => Span::Frames(frames.parse().map_err(|_| bad())?),
            None => Span::Seconds(text.parse().map_err(|_| bad())?),
        };
        span.checked()
    }

    fn checked(self) -> Result<Span, String> {
        match self {
            Span::Seconds(s) if !(0.0..=MAX_SECONDS).contains(&s) => {
                Err(format!("{s} s is out of range: use 0 to 86400 (24 hours)"))
            }
            other => Ok(other),
        }
    }

    pub fn seconds(self, fps: u32) -> f64 {
        match self {
            Span::Seconds(s) => s,
            Span::Frames(f) => f as f64 / f64::from(fps),
        }
    }

    /// Exact frame count, or an error that names the nearest lengths that work.
    pub fn frames(self, fps: u32) -> Result<u64, String> {
        let seconds = match self {
            Span::Frames(f) => return Ok(f),
            Span::Seconds(s) => s,
        };
        let exact = seconds * f64::from(fps);
        if (exact - exact.round()).abs() <= WHOLE {
            return Ok(exact.round() as u64);
        }
        let below = exact.floor() as u64;
        let option = |f: u64| format!("{} s (\"{f}f\")", show_seconds(f, fps));
        let nearest = match below {
            0 => option(1),
            _ => format!("{} or {}", option(below), option(below + 1)),
        };
        Err(format!(
            "{seconds} s is {} frames at {fps} fps, not a whole number. Nearest: {nearest}",
            trim(format!("{exact:.4}"))
        ))
    }
}

impl<'de> Deserialize<'de> for Span {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match toml::Value::deserialize(deserializer)? {
            toml::Value::Float(s) => Span::Seconds(s).checked(),
            toml::Value::Integer(s) => Span::Seconds(s as f64).checked(),
            toml::Value::String(text) => Span::parse(&text),
            _ => Err("use seconds like 7.5 or frames like \"225f\"".into()),
        }
        .map_err(D::Error::custom)
    }
}

/// Seconds with up to 6 decimals, without trailing zeros.
pub fn show_seconds(frames: u64, fps: u32) -> String {
    trim(format!("{:.6}", frames as f64 / f64::from(fps)))
}

fn trim(text: String) -> String {
    text.trim_end_matches('0').trim_end_matches('.').to_owned()
}

/// What the file asks for, in frames that may be fractional while stretching.
#[derive(Debug, Clone, Copy)]
pub struct Wanted {
    /// `None` shares whatever the other scenes leave over.
    pub frames: Option<f64>,
    /// Overlap with the scene before.
    pub transition: f64,
}

/// Where one scene sits in the finished video.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Slot {
    pub start: u64,
    pub frames: u64,
    pub transition: u64,
}

impl Slot {
    pub fn end(&self) -> u64 {
        self.start + self.frames
    }
}

/// Places whole-frame scenes one after another. They must add up to `total`.
pub fn place(total: u64, scenes: &[Wanted], fps: u32) -> Result<Vec<Slot>, String> {
    let overlap: u64 = scenes.iter().map(|s| s.transition as u64).sum();
    let known: u64 = scenes.iter().filter_map(|s| s.frames).sum::<f64>() as u64;
    let open = scenes.iter().filter(|s| s.frames.is_none()).count() as u64;
    let length = |f: u64| format!("{f} frames ({} s)", show_seconds(f, fps));

    let spare = (total + overlap).checked_sub(known);
    let spare = match spare {
        Some(spare) if (open == 0 && spare == 0) || (open > 0 && spare >= open) => spare,
        _ => {
            let mut message = format!(
                "the scenes add up to {}",
                length(known.saturating_sub(overlap))
            );
            if overlap > 0 {
                message += &format!(" once their transitions overlap by {}", length(overlap));
            }
            message += &format!(", but duration is {}", length(total));
            if open > 0 {
                message +=
                    &format!(", which leaves no room for {open} scene(s) without a duration");
            }
            return Err(message + ". Change a scene, or set stretch = true to scale them to fit");
        }
    };

    let mut slots: Vec<Slot> = Vec::with_capacity(scenes.len());
    let mut opened = 0;
    for scene in scenes {
        let frames = match scene.frames {
            Some(frames) => frames as u64,
            None => {
                opened += 1;
                spare / open + u64::from(opened <= spare % open)
            }
        };
        let transition = scene.transition as u64;
        let start = slots
            .last()
            .map_or(0, |s| s.end())
            .saturating_sub(transition);
        slots.push(Slot {
            start,
            frames,
            transition,
        });
    }
    check_overlaps(&slots)?;
    Ok(slots)
}

/// Scales scene lengths and transitions so together they fill exactly `total`.
/// Boundaries are rounded, not lengths, so rounding never adds up to a lost frame.
pub fn stretch(total: u64, scenes: &[(f64, f64)]) -> Result<Vec<Slot>, String> {
    let mut starts = Vec::with_capacity(scenes.len());
    let mut end = 0.0;
    for (frames, transition) in scenes {
        let start = end - transition;
        starts.push(start);
        end = start + frames;
    }
    if end <= 0.0 {
        return Err("the scenes have no length to stretch".into());
    }
    let factor = total as f64 / end;
    let start = |i: usize| (starts[i] * factor).round().max(0.0) as u64;
    let transition = |i: usize| match scenes[i].1 {
        t if t > 0.0 => ((t * factor).round() as u64).max(1),
        _ => 0,
    };
    let slots: Vec<Slot> = (0..scenes.len())
        .map(|i| {
            let end = if i + 1 == scenes.len() {
                total
            } else {
                start(i + 1) + transition(i + 1)
            };
            Slot {
                start: start(i),
                frames: end.saturating_sub(start(i)),
                transition: transition(i),
            }
        })
        .collect();
    check_overlaps(&slots)?;
    Ok(slots)
}

fn check_overlaps(slots: &[Slot]) -> Result<(), String> {
    for (i, slot) in slots.iter().enumerate() {
        let out = slots.get(i + 1).map_or(0, |next| next.transition);
        if slot.frames == 0 {
            return Err(format!(
                "scene {} would get 0 frames: make the video longer",
                i + 1
            ));
        }
        if slot.transition + out > slot.frames {
            return Err(format!(
                "scene {} is {} frames, shorter than its transitions ({} in + {out} out)",
                i + 1,
                slot.frames,
                slot.transition
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn want(frames: Option<f64>, transition: f64) -> Wanted {
        Wanted { frames, transition }
    }

    /// Every frame of the video is covered, and overlaps are exactly the transitions.
    fn assert_fills(slots: &[Slot], total: u64) {
        assert_eq!(slots[0].start, 0);
        for pair in slots.windows(2) {
            assert_eq!(pair[1].start + pair[1].transition, pair[0].end());
        }
        assert_eq!(slots.last().unwrap().end(), total);
    }

    #[test]
    fn counts_whole_frames_despite_float_noise() {
        assert_eq!(Span::Seconds(7.3).frames(30), Ok(219));
        assert_eq!(Span::Seconds(7.3).frames(60), Ok(438));
        assert_eq!(Span::Seconds(0.5).frames(24), Ok(12));
        assert_eq!(Span::Seconds(3600.0).frames(60), Ok(216_000));
        assert_eq!(Span::Frames(175).frames(24), Ok(175));
    }

    #[test]
    fn names_the_nearest_lengths_and_accepts_them_back() {
        assert_eq!(
            Span::Seconds(7.3).frames(24).unwrap_err(),
            "7.3 s is 175.2 frames at 24 fps, not a whole number. \
             Nearest: 7.291667 s (\"175f\") or 7.333333 s (\"176f\")"
        );
        assert_eq!(Span::parse("7.291667").unwrap().frames(24), Ok(175));
        assert_eq!(Span::parse("176f").unwrap().frames(24), Ok(176));
        let tiny = Span::Seconds(0.01).frames(24).unwrap_err();
        assert!(tiny.ends_with("Nearest: 0.041667 s (\"1f\")"), "{tiny}");
    }

    #[test]
    fn rejects_text_that_is_not_a_length() {
        for text in ["-1", "nan", "inf", "7s", "1.5f", "", "999999"] {
            assert!(Span::parse(text).is_err(), "{text}");
        }
    }

    #[test]
    fn transitions_count_once_towards_the_total() {
        let slots = place(105, &[want(Some(60.0), 0.0), want(Some(60.0), 15.0)], 30).unwrap();
        assert_eq!(
            slots[1],
            Slot {
                start: 45,
                frames: 60,
                transition: 15
            }
        );
        assert_fills(&slots, 105);
    }

    #[test]
    fn open_scenes_share_the_rest() {
        let scenes = [want(Some(30.0), 0.0), want(None, 10.0), want(None, 0.0)];
        let slots = place(101, &scenes, 30).unwrap();
        assert_eq!((slots[1].frames, slots[2].frames), (41, 40));
        assert_fills(&slots, 101);
    }

    #[test]
    fn rejects_scenes_that_do_not_add_up() {
        let err = place(300, &[want(Some(200.0), 0.0), want(Some(90.0), 15.0)], 30).unwrap_err();
        assert!(err.contains("add up to 275 frames (9.166667 s)"), "{err}");
        assert!(err.contains("duration is 300 frames (10 s)"), "{err}");
        assert!(place(30, &[want(Some(30.0), 0.0), want(None, 0.0)], 30).is_err());
        assert!(place(30, &[want(Some(40.0), 0.0)], 30).is_err());
    }

    #[test]
    fn stretch_fills_every_total_exactly() {
        let scenes = [(60.0, 0.0), (45.0, 10.0), (91.0, 15.0), (33.0, 0.0)];
        for total in 40..2000 {
            let slots = stretch(total, &scenes).unwrap();
            assert_fills(&slots, total);
        }
    }

    #[test]
    fn rejects_transitions_longer_than_a_scene() {
        let err = place(
            20,
            &[
                want(Some(10.0), 0.0),
                want(Some(20.0), 10.0),
                want(Some(11.0), 11.0),
            ],
            30,
        )
        .unwrap_err();
        assert!(err.contains("scene 2 is 20 frames"), "{err}");
        assert!(stretch(2, &[(60.0, 0.0), (60.0, 30.0), (60.0, 30.0)]).is_err());
    }
}
