//! Who reads a line, in which mood, and in which order the voice services are tried.

use serde::Deserialize;
use std::path::{Path, PathBuf};

/// One word for how a line is read. Every service gets it in the form it understands.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mood {
    Calm,
    Excited,
    Playful,
    Warm,
    Sad,
    Spooky,
    Tense,
    Amazed,
    Quiet,
}

/// What a mood means in words and numbers.
pub struct Delivery {
    pub words: &'static str,
    /// Letters a second.
    pub pace: f64,
    /// -1 for soft and flat, 1 for loud and lively.
    pub energy: f64,
    /// Loudness in the finished video, in dB below full scale.
    pub level: f64,
}

impl Mood {
    pub fn delivery(self) -> Delivery {
        let (words, pace, energy, level) = match self {
            Mood::Calm => ("calm and natural, relaxed", 14.0, 0.0, -19.0),
            Mood::Excited => (
                "excited, bright and proud, smiling, quick",
                15.5,
                1.0,
                -17.0,
            ),
            Mood::Playful => (
                "playful, trying not to laugh, quick, a tiny pause before the joke",
                16.0,
                0.6,
                -18.0,
            ),
            Mood::Warm => ("warm and tender, smiling softly", 13.0, -0.3, -20.0),
            Mood::Sad => (
                "very quiet and sad, slow, soft, almost whispering",
                10.5,
                -1.0,
                -23.0,
            ),
            Mood::Spooky => (
                "whispering, spooky, low and slow, like a ghost story",
                11.0,
                -1.0,
                -20.0,
            ),
            Mood::Tense => ("urgent and breathless, fast", 17.0, 0.8, -17.0),
            Mood::Amazed => (
                "amazed, starts soft then louder and louder, full of wonder",
                13.0,
                0.6,
                -17.5,
            ),
            Mood::Quiet => ("very slow, very quiet, serious", 9.0, -1.0, -21.5),
        };
        Delivery {
            words,
            pace,
            energy,
            level,
        }
    }
}

/// How a line without a mood is treated.
pub const PLAIN: Delivery = Delivery {
    words: "",
    pace: 14.0,
    energy: 0.0,
    level: -18.0,
};

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    /// Gemini while its free limit lasts, then the voices on this PC.
    #[default]
    Auto,
    Gemini,
    Kokoro,
    VoxCpm2,
    Windows,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    English,
    Taglish,
}

/// Who reads the lines that don't say so themselves.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Narrator {
    #[serde(default)]
    pub service: Service,
    #[serde(default)]
    pub language: Language,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub style: String,
    pub mood: Option<Mood>,
}

/// What one line asks for.
pub struct Request<'a> {
    pub text: &'a str,
    pub name: &'a str,
    pub style: &'a str,
    pub mood: Option<Mood>,
    pub rate: Option<i32>,
}

/// A service that makes lines beforehand, with `videogen narrate`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Engine {
    Gemini,
    Kokoro,
    VoxCpm2,
}

impl Engine {
    pub fn name(self) -> &'static str {
        match self {
            Engine::Gemini => "Gemini",
            Engine::Kokoro => "Kokoro",
            Engine::VoxCpm2 => "VoxCPM2",
        }
    }
}

/// One way to read a line, and the file it is kept in.
#[derive(Debug, Clone, PartialEq)]
pub struct Take {
    pub engine: Engine,
    pub voice: String,
    /// Mood and style in words, for the services that follow them.
    pub direction: String,
    /// Kokoro's speed. The other services take it from the direction.
    pub speed: f64,
    pub mood: Option<Mood>,
    pub saved: PathBuf,
}

impl Take {
    pub fn delivery(&self) -> Delivery {
        self.mood.map_or(PLAIN, Mood::delivery)
    }
}

/// The ways to read a line, best first. Every line of a video gets the same services in the same order.
pub fn takes(narrator: &Narrator, line: &Request, folder: &Path) -> Result<Vec<Take>, String> {
    use Engine::{Gemini, Kokoro, VoxCpm2};
    let taglish = narrator.language == Language::Taglish;
    let engines: &[Engine] = match (narrator.service, taglish) {
        (Service::Auto, false) => &[Gemini, Kokoro, VoxCpm2],
        (Service::Auto, true) => &[Gemini, VoxCpm2],
        (Service::Gemini, _) => &[Gemini],
        (Service::Kokoro, false) => &[Kokoro],
        (Service::Kokoro, true) => {
            return Err(
                "service: Kokoro can't speak Taglish. Leave service out, or use \"voxcpm2\"".into(),
            );
        }
        (Service::VoxCpm2, _) => &[VoxCpm2],
        (Service::Windows, _) => &[],
    };
    let rate = line.rate.unwrap_or(0);
    if !(-10..=10).contains(&rate) {
        return Err(format!(
            "rate: {rate} is out of range, use -10 (slow) to 10 (fast)"
        ));
    }
    if line.rate.is_some() && !engines.contains(&Kokoro) {
        return Err("rate: only Kokoro and Windows voices have one. Use mood instead".into());
    }
    if narrator.service == Service::Kokoro && !line.style.is_empty() {
        return Err(
            "style: Kokoro can't follow one. Use mood, which changes its speed and loudness".into(),
        );
    }
    let role = role(line.name);
    if narrator.service == Service::Auto && role.is_none() {
        return Err(format!(
            "name: \"{}\" belongs to one service. Use \"main\", \"second\" or \"warm\", \
             or set service in [narrator]",
            line.name
        ));
    }

    let words = line.mood.map_or("", |mood| mood.delivery().words);
    let direction = [words, line.style]
        .iter()
        .filter(|w| !w.is_empty())
        .copied()
        .collect::<Vec<_>>()
        .join(", ");
    engines
        .iter()
        .map(|&engine| {
            let voice = voice(engine, role, line.name)?;
            let mood = line.mood.map(|m| format!("{m:?}")).unwrap_or_default();
            let id = match engine {
                Gemini => line_id(&[&voice, &direction, line.text]),
                Kokoro => line_id(&["kokoro", &voice, &rate.to_string(), &mood, line.text]),
                VoxCpm2 => line_id(&["voxcpm2", &voice, &direction, line.text]),
            };
            // A little quicker than Kokoro's own pace, which drags in a video.
            let mood_speed = line
                .mood
                .map_or(1.0, |m| (m.delivery().pace / PLAIN.pace).powf(0.5));
            Ok(Take {
                engine,
                voice,
                direction: direction.clone(),
                speed: 1.1 * (1.0 + f64::from(rate) * 0.05) * mood_speed,
                mood: line.mood,
                saved: folder.join("voices").join(format!("{id}.wav")),
            })
        })
        .collect()
}

#[derive(Clone, Copy)]
enum Role {
    Main,
    Second,
    Warm,
}

fn role(name: &str) -> Option<Role> {
    match name.to_ascii_lowercase().as_str() {
        "" | "main" => Some(Role::Main),
        "second" => Some(Role::Second),
        "warm" => Some(Role::Warm),
        _ => None,
    }
}

fn voice(engine: Engine, role: Option<Role>, name: &str) -> Result<String, String> {
    let house = role.map(|role| match (engine, role) {
        (Engine::Gemini, Role::Main) => "Puck",
        (Engine::Gemini, Role::Second) => "Fenrir",
        (Engine::Gemini, Role::Warm) => "Aoede",
        (Engine::Kokoro, Role::Main) => "am_fenrir",
        (Engine::Kokoro, Role::Second) => "am_michael",
        (Engine::Kokoro, Role::Warm) => "af_heart",
        (Engine::VoxCpm2, Role::Main) => "main",
        (Engine::VoxCpm2, Role::Second) => "second",
        (Engine::VoxCpm2, Role::Warm) => "warm",
    });
    match (house, engine) {
        (Some(voice), _) => Ok(voice.into()),
        (None, Engine::Gemini) => Ok(name.into()),
        (None, Engine::Kokoro) => kokoro_voice(name),
        (None, Engine::VoxCpm2) => {
            let plain = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '_';
            if name.chars().all(plain) {
                return Ok(name.to_ascii_lowercase());
            }
            Err(format!(
                "name: \"{name}\" must be letters, digits and dashes, like its guide recording"
            ))
        }
    }
}

/// The house voices by first name, or any English voice by its full name such as `af_bella`.
fn kokoro_voice(name: &str) -> Result<String, String> {
    let full = match name.to_ascii_lowercase().as_str() {
        "fenrir" => "am_fenrir".into(),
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

/// A file name that changes when the voice, the direction or the words change (64-bit FNV-1a).
fn line_id(parts: &[&str]) -> String {
    let bytes = parts.iter().flat_map(|part| part.bytes().chain([0]));
    let hash = bytes.fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
    });
    format!("{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(
        service: Service,
        language: Language,
        name: &str,
        rate: Option<i32>,
    ) -> Result<Vec<Take>, String> {
        let narrator = Narrator {
            service,
            language,
            ..Narrator::default()
        };
        let line = Request {
            text: "Hi",
            name,
            style: "",
            mood: Some(Mood::Sad),
            rate,
        };
        takes(&narrator, &line, Path::new("film"))
    }

    fn order(takes: &[Take]) -> Vec<(Engine, &str)> {
        takes.iter().map(|t| (t.engine, t.voice.as_str())).collect()
    }

    #[test]
    fn gemini_comes_first_then_the_voices_on_this_pc() {
        let english = ask(Service::Auto, Language::English, "", None).unwrap();
        let expected = [
            (Engine::Gemini, "Puck"),
            (Engine::Kokoro, "am_fenrir"),
            (Engine::VoxCpm2, "main"),
        ];
        assert_eq!(order(&english), expected);
        let taglish = ask(Service::Auto, Language::Taglish, "second", None).unwrap();
        assert_eq!(
            order(&taglish),
            [(Engine::Gemini, "Fenrir"), (Engine::VoxCpm2, "second")]
        );
        assert!(
            ask(Service::Kokoro, Language::Taglish, "", None)
                .unwrap_err()
                .contains("can't speak Taglish")
        );
    }

    #[test]
    fn names_belong_to_a_service_or_a_role() {
        assert!(
            ask(Service::Auto, Language::English, "Puck", None)
                .unwrap_err()
                .contains("\"main\", \"second\"")
        );
        let voice =
            |service, name| ask(service, Language::English, name, None).map(|t| t[0].voice.clone());
        assert_eq!(voice(Service::Gemini, "Zephyr").unwrap(), "Zephyr");
        assert_eq!(voice(Service::Kokoro, "Michael").unwrap(), "am_michael");
        assert_eq!(voice(Service::Kokoro, "bf_emma").unwrap(), "bf_emma");
        assert!(
            voice(Service::Kokoro, "Zira")
                .unwrap_err()
                .contains("isn't a Kokoro voice")
        );
        assert_eq!(voice(Service::VoxCpm2, "Me").unwrap(), "me");
        assert!(voice(Service::VoxCpm2, "../me").is_err());
    }

    #[test]
    fn moods_reach_every_service() {
        let takes = ask(Service::Auto, Language::English, "", Some(2)).unwrap();
        assert!(takes[0].direction.contains("sad") && takes[2].direction.contains("sad"));
        assert!(takes[1].speed < 1.1 * 1.1, "{}", takes[1].speed);
        assert!(Mood::Sad.delivery().level < Mood::Excited.delivery().level - 4.0);
        assert!(
            ask(Service::Auto, Language::English, "", Some(11))
                .unwrap_err()
                .contains("rate: 11")
        );
        assert!(
            ask(Service::Gemini, Language::English, "", Some(1))
                .unwrap_err()
                .contains("Use mood")
        );
    }

    #[test]
    fn a_changed_line_gets_a_new_file() {
        let narrator = Narrator::default();
        let file = |text, mood| {
            let line = Request {
                text,
                name: "",
                style: "",
                mood,
                rate: None,
            };
            takes(&narrator, &line, Path::new(""))
                .unwrap()
                .into_iter()
                .map(|t| t.saved)
                .collect::<Vec<_>>()
        };
        let first = file("Hi", None);
        assert_eq!(first, file("Hi", None));
        for other in [file("Ho", None), file("Hi", Some(Mood::Sad))] {
            assert!(first.iter().zip(&other).all(|(a, b)| a != b));
        }
    }
}
