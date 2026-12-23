//! `videogen narrate`: makes the voice lines with the first service that can finish them all.

use crate::audio::RATE;
use crate::cast::{Engine, Take};
use crate::scene::{Speaker, Video};
use crate::split::{Heard, cut, doubtful, pauses, sentences};
use crate::voice::{Reply, powershell, recording, run};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

const KOKORO: &str = include_str!("kokoro.py");
const VOXCPM2: &str = include_str!("voxcpm2.py");
const GEMINI: &str = include_str!("gemini.ps1");
const HEAR: &str = include_str!("hear.ps1");
const GEMINI_URL: &str = "https://generativelanguage.googleapis.com/v1beta/interactions";
/// Each model has its own free limit, so the lighter one takes over when the first runs out.
const GEMINI_MODELS: [&str; 2] = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts"];

struct Line<'a> {
    label: &'a str,
    text: &'a str,
    takes: &'a [Take],
}

/// Finished lines are kept, so a later run continues where this one stopped.
pub fn narrate(video: &Video) -> Result<(), String> {
    let lines: Vec<Line> = video
        .scenes
        .iter()
        .filter_map(
            |scene| match scene.voice.as_ref().map(|v| (&v.speaker, &v.text)) {
                Some((Speaker::Made(takes), text)) => Some(Line {
                    label: &scene.label,
                    text,
                    takes,
                }),
                _ => None,
            },
        )
        .collect();
    let Some(first) = lines.first() else {
        return Err(
            "there is nothing to make: no scene has a line for Gemini, Kokoro or VoxCPM2".into(),
        );
    };
    let mut problems = Vec::new();
    for (rank, take) in first.takes.iter().enumerate() {
        let missing: Vec<(&Line, &Take)> = lines
            .iter()
            .map(|line| (line, &line.takes[rank]))
            .filter(|(_, take)| !take.saved.is_file())
            .collect();
        let name = take.engine.name();
        println!(
            "{name}: {} line(s), {} already made",
            lines.len(),
            lines.len() - missing.len()
        );
        let made = match take.engine {
            _ if missing.is_empty() => Ok(()),
            Engine::Gemini => gemini(&missing),
            Engine::Kokoro => kokoro(&missing),
            Engine::VoxCpm2 => voxcpm2(&missing),
        };
        match made {
            Ok(()) => {
                println!("{name} reads this video");
                return Ok(());
            }
            Err(problem) => {
                println!("{name} can't finish it: {problem}");
                problems.push(format!("{name}: {problem}"));
            }
        }
    }
    Err(format!(
        "no voice could read every line\n  {}",
        problems.join("\n  ")
    ))
}

fn home(setting: &str, name: &str) -> PathBuf {
    match std::env::var_os(setting) {
        Some(folder) => PathBuf::from(folder),
        None => std::env::home_dir()
            .unwrap_or_default()
            .join(".videogen")
            .join(name),
    }
}

/// The Python that `scripts/setup-kokoro.ps1` installs. VoxCPM2 borrows it.
fn python() -> Result<PathBuf, String> {
    let python = home("VIDEOGEN_KOKORO", "kokoro")
        .join("venv")
        .join("Scripts")
        .join("python.exe");
    match python.is_file() {
        true => Ok(python),
        false => {
            Err("not installed. Run scripts\\setup-kokoro.ps1 from the videogen folder".into())
        }
    }
}

/// All lines go to one process, because loading the model takes longer than reading a line.
fn run_python(script: &str, folder: &Path, fields: &[String]) -> Result<(), String> {
    let mut command = Command::new(python()?);
    command.args(["-I", "-c", script]);
    let folder = folder.display().to_string();
    let input: String = [&folder]
        .into_iter()
        .chain(fields)
        .map(|f| format!("{f}\0"))
        .collect();
    let reply = run(command, &input)?;
    match reply.code {
        Some(0) => Ok(()),
        _ => Err(reply
            .errors
            .lines()
            .last()
            .unwrap_or("it stopped without a reason")
            .to_owned()),
    }
}

fn plain(text: &str) -> String {
    text.replace('\0', " ")
}

fn kokoro(lines: &[(&Line, &Take)]) -> Result<(), String> {
    let fields: Vec<String> = lines
        .iter()
        .flat_map(|(line, take)| {
            [
                take.saved.display().to_string(),
                take.voice.clone(),
                take.speed.to_string(),
                plain(line.text),
            ]
        })
        .collect();
    run_python(KOKORO, &home("VIDEOGEN_KOKORO", "kokoro"), &fields)
}

fn voxcpm2(lines: &[(&Line, &Take)]) -> Result<(), String> {
    let folder = home("VIDEOGEN_VOXCPM2", "voxcpm2");
    if !folder.join("bin").join("llama-server.exe").is_file() {
        return Err(
            "not installed. Run scripts\\setup-voxcpm2.ps1 from the videogen folder".into(),
        );
    }
    println!("  this takes a few seconds for every second of speech");
    let fields: Vec<String> = lines
        .iter()
        .flat_map(|(line, take)| {
            let delivery = take.delivery();
            [
                take.saved.display().to_string(),
                take.voice.clone(),
                take.direction.clone(),
                delivery.pace.to_string(),
                delivery.energy.to_string(),
                plain(line.text),
            ]
        })
        .collect();
    run_python(VOXCPM2, &folder, &fields)
}

/// The free tier allows few requests but long ones, so lines of one voice share a request.
fn gemini(lines: &[(&Line, &Take)]) -> Result<(), String> {
    let mut models = GEMINI_MODELS.iter();
    let mut model = models.next().copied().unwrap_or_default();
    let mut waiting = grouped(lines);
    while let Some(group) = waiting.pop() {
        let sound = loop {
            match ask_gemini(model, &group) {
                Ok(sound) => break sound,
                Err(Refusal::UsedUp(reason)) => {
                    model = models.next().copied().ok_or(reason)?;
                    println!("  today's free limit is used up, going on with {model}");
                }
                Err(Refusal::Other(reason)) => return Err(reason),
            }
        };
        let again = keep_lines(&group, &sound)?;
        println!("  {} line(s) made", group.len() - again.len());
        // A line that couldn't be cut out safely gets a request of its own.
        waiting.extend(again.into_iter().map(|line| vec![line]));
    }
    Ok(())
}

type Group<'a> = Vec<(&'a Line<'a>, &'a Take)>;

/// Groups are returned last first, ready to be popped in story order.
fn grouped<'a>(lines: &[(&'a Line<'a>, &'a Take)]) -> Vec<Group<'a>> {
    const LINES: usize = 10;
    const LETTERS: usize = 600;
    let mut groups: Vec<Group> = Vec::new();
    for &(line, take) in lines {
        let fits = groups.last().is_some_and(|group| {
            let letters: usize = group.iter().map(|(l, _)| l.text.len()).sum();
            group[0].1.voice == take.voice
                && group.len() < LINES
                && letters + line.text.len() <= LETTERS
        });
        match groups.last_mut() {
            Some(group) if fits => group.push((line, take)),
            _ => groups.push(vec![(line, take)]),
        }
    }
    groups.reverse();
    groups
}

/// Saves every line that can be cut out safely and returns the others.
fn keep_lines<'a>(group: &Group<'a>, sound: &[u8]) -> Result<Group<'a>, String> {
    let saved = &group[0].1.saved;
    let fail = |e: std::io::Error| format!("couldn't write {}: {e}", saved.display());
    if let Some(folder) = saved.parent() {
        std::fs::create_dir_all(folder).map_err(fail)?;
    }
    let whole = saved.with_extension("whole.wav");
    std::fs::write(&whole, sound).map_err(fail)?;
    if group.len() == 1 {
        std::fs::rename(&whole, saved).map_err(fail)?;
        return Ok(Vec::new());
    }
    let samples = recording(&whole);
    let heard = hear(&whole, group);
    std::fs::remove_file(&whole).map_err(fail)?;
    let samples = samples?;
    let total = samples.len() as f64 / f64::from(RATE);
    let sizes: Vec<f64> = group
        .iter()
        .map(|(line, take)| (line.text.chars().count() as f64 + 6.0) / take.delivery().pace)
        .collect();
    let Some(pieces) = cut(&sizes, &pauses(&samples), &heard, total) else {
        return Ok(group.clone());
    };
    let doubts = doubtful(&sizes, &pieces, &heard);
    let mut again = Vec::new();
    for (((from, to), doubt), &(line, take)) in pieces.into_iter().zip(doubts).zip(group) {
        if doubt {
            again.push((line, take));
            continue;
        }
        let at = |seconds: f64| ((seconds * f64::from(RATE)) as usize).min(samples.len());
        write_wav(
            &take.saved,
            &samples[at((from - 0.05).max(0.0))..at(to + 0.08)],
        )?;
    }
    Ok(again)
}

/// Where Windows' offline recogniser hears each sentence. It only knows English, so for other
/// languages it finds nothing and the pauses decide alone.
fn hear(whole: &Path, group: &Group) -> Vec<Heard> {
    let spoken: Vec<(usize, String)> = group
        .iter()
        .enumerate()
        .flat_map(|(i, (line, _))| sentences(line.text).into_iter().map(move |s| (i, s)))
        .collect();
    let list: Vec<&str> = spoken
        .iter()
        .map(|(_, sentence)| sentence.as_str())
        .collect();
    let Ok(path) = std::path::absolute(whole) else {
        return Vec::new();
    };
    let Ok(reply) = run(
        powershell(HEAR),
        &format!("{}\n{}", path.display(), list.join("\n")),
    ) else {
        return Vec::new();
    };
    in_order(&String::from_utf8_lossy(&reply.bytes), &spoken)
}

/// Keeps confident results that follow the order of the text. The others were misheard.
fn in_order(found: &str, spoken: &[(usize, String)]) -> Vec<Heard> {
    let mut heard = Vec::new();
    let mut next = 0;
    for result in found.lines() {
        let mut parts = result.trim().split('|');
        let index = parts.next().and_then(|p| p.parse::<usize>().ok());
        let numbers: Vec<f64> = parts.filter_map(|p| p.parse().ok()).collect();
        if let Some(index) = index
            && let [at, sure] = numbers[..]
            && sure > 0.6
            && (next..next + 5).contains(&index)
            && let Some((line, _)) = spoken.get(index)
        {
            heard.push(Heard { line: *line, at });
            next = index + 1;
        }
    }
    heard
}

fn write_wav(file: &Path, samples: &[i16]) -> Result<(), String> {
    let size = samples.len() as u32 * 2;
    let mut bytes = Vec::with_capacity(size as usize + 44);
    bytes.extend(b"RIFF");
    bytes.extend((size + 36).to_le_bytes());
    bytes.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    bytes.extend(RATE.to_le_bytes());
    bytes.extend((RATE * 2).to_le_bytes());
    bytes.extend(b"\x02\0\x10\0data");
    bytes.extend(size.to_le_bytes());
    bytes.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
    let part = file.with_extension("part");
    std::fs::write(&part, bytes)
        .and_then(|()| std::fs::rename(&part, file))
        .map_err(|e| format!("couldn't write {}: {e}", file.display()))
}

enum Refusal {
    /// Nothing more today from this model.
    UsedUp(String),
    Other(String),
}

/// Asks again when Gemini says how many seconds to wait, which is how the free tier paces requests.
fn ask_gemini(model: &str, group: &Group) -> Result<Vec<u8>, Refusal> {
    const TRIES: u32 = 6;
    let clean = |text: &str| text.replace(['\u{1e}', '\u{1f}'], " ");
    let lines: Vec<String> = group
        .iter()
        .map(|(line, take)| format!("{}\u{1f}{}", clean(&take.direction), clean(line.text)))
        .collect();
    let input = format!(
        "{GEMINI_URL}\n{model}\n{}\n{}",
        group[0].1.voice,
        lines.join("\u{1e}")
    );
    let mut reply = run(powershell(GEMINI), &input).map_err(Refusal::Other)?;
    for _ in 1..TRIES {
        let Some(seconds) = wait_hint(&reply.errors).filter(|_| reply.code == Some(5)) else {
            break;
        };
        println!("  waiting {seconds} s for the per-minute limit");
        std::thread::sleep(Duration::from_secs(seconds));
        reply = run(powershell(GEMINI), &input).map_err(Refusal::Other)?;
    }
    let first = group[0].0.label;
    match reply {
        Reply {
            code: Some(0),
            bytes,
            ..
        } if bytes.starts_with(b"RIFF") => Ok(bytes),
        Reply { code: Some(0), .. } => Err(Refusal::Other(format!(
            "{first}: Gemini sent something that isn't a WAV file"
        ))),
        Reply { code: Some(4), .. } => Err(Refusal::Other(
            "there is no key. Create one at https://aistudio.google.com/apikey and save it as the \
             user variable GEMINI_API_KEY"
                .into(),
        )),
        Reply { errors, .. } if errors.starts_with("429 ") => {
            Err(Refusal::UsedUp(explain(&errors)))
        }
        Reply { errors, .. } => Err(Refusal::Other(format!("{first}: {}", explain(&errors)))),
    }
}

/// Seconds to wait after a short limit. A daily limit gives `None`, because waiting won't help.
fn wait_hint(error: &str) -> Option<u64> {
    let detail = error.strip_prefix("429 ")?;
    if detail.contains("per day") {
        return None;
    }
    let after = detail.split("retry in ").nth(1)?;
    let digits = after.find(|c: char| !c.is_ascii_digit() && c != '.')?;
    let seconds: f64 = after[..digits].parse().ok()?;
    (after[digits..].starts_with('s') && seconds <= 120.0).then(|| seconds.ceil() as u64 + 1)
}

/// Errors arrive as an HTTP status and a message. 0 means no answer at all.
fn explain(error: &str) -> String {
    let (status, detail) = error.split_once(' ').unwrap_or(("0", error));
    match status {
        "0" => format!("couldn't be reached: {detail}"),
        "401" | "403" => format!("the key was refused: {detail}"),
        "429" => format!("the free limit is used up for now: {detail}"),
        _ => format!("it answered {status}: {detail}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cast::{Narrator, Request, takes};

    #[test]
    fn errors_say_what_happened() {
        assert_eq!(
            explain("429 Quota exceeded"),
            "the free limit is used up for now: Quota exceeded"
        );
        assert!(explain("403 bad key").starts_with("the key was refused"));
        assert!(explain("0 no such host").starts_with("couldn't be reached"));
    }

    #[test]
    fn waits_only_for_short_limits() {
        let minute = "429 Rate limit exceeded (limit: 3 requests per minute). Please retry in 46.2s or upgrade";
        assert_eq!(wait_hint(minute), Some(48));
        assert_eq!(
            wait_hint("429 limit: 50 requests per day. Please retry in 30s"),
            None
        );
        assert_eq!(wait_hint("429 Please retry in 3600s"), None);
        assert_eq!(wait_hint("429 Please retry in 2h"), None);
        assert_eq!(wait_hint("403 Please retry in 2s"), None);
    }

    #[test]
    fn requests_hold_many_lines_of_one_voice() {
        let narrator = Narrator::default();
        let make = |name| {
            let line = Request {
                text: "Hi",
                name,
                style: "",
                mood: None,
                rate: None,
            };
            takes(&narrator, &line, Path::new("")).unwrap()
        };
        let (main, second) = (make(""), make("second"));
        let long = "x".repeat(280);
        let texts = ["a", "b", "c", &long, &long, &long, "d"];
        let lines: Vec<Line> = texts
            .iter()
            .enumerate()
            .map(|(i, text)| Line {
                label: "",
                text,
                takes: if i == 2 { &second } else { &main },
            })
            .collect();
        let all: Vec<_> = lines.iter().map(|line| (line, &line.takes[0])).collect();
        let sizes: Vec<usize> = grouped(&all).iter().rev().map(Vec::len).collect();
        assert_eq!(sizes, [2, 1, 2, 2]);
    }

    #[test]
    fn misheard_sentences_are_dropped() {
        let spoken: Vec<(usize, String)> = [0, 0, 1, 2].map(|line| (line, String::new())).into();
        let found =
            "0|1.00|0.90\r\n2|4.00|0.80\r\n1|5.00|0.95\r\n3|6.00|0.30\r\nnoise\r\n3|7.00|0.70\r\n";
        let expected = [
            Heard { line: 0, at: 1.0 },
            Heard { line: 1, at: 4.0 },
            Heard { line: 2, at: 7.0 },
        ];
        assert_eq!(in_order(found, &spoken), expected);
    }
}
