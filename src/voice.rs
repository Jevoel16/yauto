//! Speech: Kokoro (offline), Gemini (online), Windows voices and recordings.

use crate::audio::{RATE, Speech};
use crate::ffmpeg::{self, Reader};
use crate::scene::{Speaker, Video, Voice};
use crate::timeline::show_seconds;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

const SPEAK: &str = include_str!("speak.ps1");
const KOKORO: &str = include_str!("kokoro.py");
/// Replaces the folder that `scripts/setup-kokoro.ps1` installs to.
const KOKORO_SETTING: &str = "VIDEOGEN_KOKORO";
const GEMINI: &str = include_str!("gemini.ps1");
const GEMINI_URL: &str = "https://generativelanguage.googleapis.com/v1beta/interactions";
const LIST: &str = "Add-Type -AssemblyName System.Speech; \
    (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | \
    Where-Object { $_.Enabled } | \
    ForEach-Object { $_.VoiceInfo.Name + ' (' + $_.VoiceInfo.Culture + ', ' + $_.VoiceInfo.Gender + ')' }";
/// Samples quieter than this count as silence at the end of a line.
const QUIET: u16 = 200;

/// Speaks every voice-over in the video and checks that each one fits its scene.
pub fn speak_all(video: &Video) -> Result<Vec<Speech>, String> {
    let mut lines: Vec<Speech> = Vec::new();
    for scene in &video.scenes {
        let Some(voice) = &scene.voice else { continue };
        let fail = |e: String| format!("{}, voice: {e}", scene.label);
        let samples = match &voice.speaker {
            Speaker::Windows { name, rate } => windows(name, *rate, &voice.text),
            Speaker::Recording(file) => recording(file),
            Speaker::Kokoro { saved, .. } | Speaker::Gemini { saved, .. } => {
                if !saved.is_file() {
                    return Err(fail(
                        "this line hasn't been made yet. Run `videogen narrate` on the scene file"
                            .into(),
                    ));
                }
                recording(saved)
            }
        }
        .map_err(fail)?;
        let length = samples.len() as f64 / f64::from(RATE);
        let whole = scene.slot.frames as f64 / f64::from(video.fps);
        fits(length, voice.start, whole).map_err(fail)?;
        let scene_start = scene.slot.start as f64 / f64::from(video.fps);
        let start = ((scene_start + voice.start) * f64::from(RATE)).round() as u64;
        if lines.last().is_some_and(|last| last.end() > start) {
            return Err(fail(format!(
                "it starts at {} s of the video, before the previous line has finished. \
                 Start it later, for example after the transition",
                show_seconds(start, RATE)
            )));
        }
        lines.push(Speech {
            start,
            samples,
            volume: voice.volume,
        });
    }
    Ok(lines)
}

fn fits(speech: f64, start: f64, scene: f64) -> Result<(), String> {
    if start + speech <= scene {
        return Ok(());
    }
    let from = match start {
        s if s > 0.0 => format!(" and the line starts at {s:.2} s"),
        _ => String::new(),
    };
    Err(format!(
        "the speech is {speech:.2} s long, but the scene is {scene:.2} s{from}. \
         Shorten the text, speak faster, or make the scene at least {:.2} s",
        start + speech
    ))
}

fn powershell(script: &str) -> Command {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let program = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut command = Command::new(program);
    command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    command
}

struct Reply {
    code: Option<i32>,
    bytes: Vec<u8>,
    errors: String,
}

/// The scripts never change. Everything else goes in on stdin, so it can't run as a command.
fn run(mut command: Command, input: &str) -> Result<Reply, String> {
    let program = command.get_program().to_string_lossy().into_owned();
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("couldn't start {program}: {e}"))?;
    let sent = match child.stdin.take() {
        Some(mut stdin) => stdin.write_all(input.as_bytes()),
        None => Ok(()),
    };
    let output = child
        .wait_with_output()
        .map_err(|e| format!("speech failed: {e}"))?;
    if output.status.success() {
        sent.map_err(|e| format!("speech failed: {e}"))?;
    }
    Ok(Reply {
        code: output.status.code(),
        bytes: output.stdout,
        errors: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    })
}

fn windows(name: &str, rate: i32, text: &str) -> Result<Vec<i16>, String> {
    let reply = run(powershell(SPEAK), &format!("{name}\n{rate}\n{text}"))?;
    match reply.code {
        Some(0) => {}
        Some(3) => return Err(format!("name: \"{name}\": {}", reply.errors)),
        _ => return Err(format!("Windows couldn't read the text: {}", reply.errors)),
    }
    let samples = reply
        .bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes(*b))
        .collect();
    trimmed(samples).ok_or_else(|| "text: the voice said nothing. It needs words to read".into())
}

fn recording(file: &Path) -> Result<Vec<i16>, String> {
    let mut reader =
        Reader::sound(&ffmpeg::find()?, file, 0.0, None).map_err(|e| format!("file: {e}"))?;
    let mut samples = Vec::new();
    let mut block = vec![0; RATE as usize * 8];
    loop {
        let read = reader.read(&mut block).map_err(|e| format!("file: {e}"))?;
        for [a, b, c, d, e, f, g, h] in block[..read].as_chunks::<8>().0 {
            let both = f32::from_le_bytes([*a, *b, *c, *d]) + f32::from_le_bytes([*e, *f, *g, *h]);
            samples.push((both / 2.0 * 32_767.0) as i16);
        }
        if read < block.len() {
            break;
        }
    }
    trimmed(samples).ok_or_else(|| format!("file: {} is silent", file.display()))
}

/// Makes every line that isn't saved yet. Finished lines are kept, so it can continue later.
pub fn narrate(video: &Video) -> Result<(), String> {
    let lines: Vec<(&str, &Voice)> = video
        .scenes
        .iter()
        .filter_map(|scene| Some((scene.label.as_str(), scene.voice.as_ref()?)))
        .filter(|(_, voice)| voice.speaker.saved().is_some())
        .collect();
    if lines.is_empty() {
        return Err(
            "there is nothing to make: no scene has a voice line for Kokoro or Gemini".into(),
        );
    }
    let missing: Vec<_> = lines
        .iter()
        .filter(|(_, voice)| voice.speaker.saved().is_some_and(|saved| !saved.is_file()))
        .collect();
    let ready = lines.len() - missing.len();
    println!("{} line(s), {ready} already made", lines.len());
    kokoro(missing.iter().map(|(_, voice)| *voice))?;
    for (label, voice) in missing {
        if let Speaker::Gemini {
            voice: name,
            style,
            saved,
        } = &voice.speaker
        {
            gemini(name, style, &voice.text, saved).map_err(|e| {
                let done = lines
                    .iter()
                    .filter(|(_, v)| v.speaker.saved().is_some_and(Path::is_file))
                    .count();
                format!(
                    "{label}, voice: {e}\n{done} of {} lines are saved. Run it again to continue",
                    lines.len()
                )
            })?;
            println!("{label}: made");
        }
    }
    Ok(())
}

/// All lines go to one process, because loading the model takes longer than reading a line.
fn kokoro<'a>(voices: impl Iterator<Item = &'a Voice>) -> Result<(), String> {
    let mut fields = Vec::new();
    for voice in voices {
        if let Speaker::Kokoro {
            voice: name,
            speed,
            saved,
        } = &voice.speaker
        {
            let text = voice.text.replace('\0', " ");
            fields.extend([
                saved.display().to_string(),
                name.clone(),
                speed.to_string(),
                text,
            ]);
        }
    }
    if fields.is_empty() {
        return Ok(());
    }
    let folder = match std::env::var_os(KOKORO_SETTING) {
        Some(folder) => PathBuf::from(folder),
        None => std::env::home_dir()
            .unwrap_or_default()
            .join(".videogen")
            .join("kokoro"),
    };
    let python = folder.join("venv").join("Scripts").join("python.exe");
    if !python.is_file() {
        return Err(format!(
            "Kokoro isn't installed in {}. Run scripts\\setup-kokoro.ps1 from the videogen folder, \
             or set service = \"windows\" in [narrator]",
            folder.display()
        ));
    }
    let input: String = [folder.display().to_string()]
        .iter()
        .chain(&fields)
        .map(|f| format!("{f}\0"))
        .collect();
    let mut command = Command::new(&python);
    command.args(["-I", "-c", KOKORO]);
    let reply = run(command, &input)?;
    if reply.code != Some(0) {
        let last = reply.errors.lines().last().unwrap_or("it gave no reason");
        return Err(format!("Kokoro stopped: {last}"));
    }
    println!("Kokoro: made {} line(s)", fields.len() / 4);
    Ok(())
}

/// Asks again when Gemini says how many seconds to wait, which is how the free tier paces requests.
fn gemini(voice: &str, style: &str, text: &str, saved: &Path) -> Result<(), String> {
    const TRIES: u32 = 6;
    let input = format!("{GEMINI_URL}\n{voice}\n{style}\n{text}");
    let mut reply = run(powershell(GEMINI), &input)?;
    for _ in 1..TRIES {
        let Some(seconds) = wait_hint(&reply.errors).filter(|_| reply.code == Some(5)) else {
            break;
        };
        println!("  waiting {seconds} s for the per-minute limit");
        std::thread::sleep(Duration::from_secs(seconds));
        reply = run(powershell(GEMINI), &input)?;
    }
    save(reply, saved)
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

fn save(reply: Reply, saved: &Path) -> Result<(), String> {
    match reply.code {
        Some(0) if reply.bytes.starts_with(b"RIFF") => {}
        Some(0) => return Err("Gemini sent something that isn't a WAV file".into()),
        Some(4) => {
            return Err(
                "there is no Gemini key. Create one at https://aistudio.google.com/apikey \
                        and save it as the user variable GEMINI_API_KEY"
                    .into(),
            );
        }
        _ => return Err(explain(&reply.errors)),
    }
    let fail = |e: std::io::Error| format!("couldn't write {}: {e}", saved.display());
    if let Some(folder) = saved.parent() {
        std::fs::create_dir_all(folder).map_err(fail)?;
    }
    let part = saved.with_extension("part");
    std::fs::write(&part, reply.bytes).map_err(fail)?;
    std::fs::rename(&part, saved).map_err(fail)
}

/// Errors arrive as an HTTP status and a message. 0 means no answer at all.
fn explain(error: &str) -> String {
    let (status, detail) = error.split_once(' ').unwrap_or(("0", error));
    match status {
        "0" => format!("Gemini couldn't be reached: {detail}"),
        "401" | "403" => format!("Gemini refused the key: {detail}"),
        "429" => format!("the Gemini limit is used up for now: {detail}"),
        _ => format!("Gemini answered {status}: {detail}"),
    }
}

fn trimmed(mut samples: Vec<i16>) -> Option<Vec<i16>> {
    samples.truncate(spoken(&samples));
    (!samples.is_empty()).then_some(samples)
}

/// Length without the silence that voices add at the end, plus a short tail.
fn spoken(samples: &[i16]) -> usize {
    let tail = RATE as usize / 20;
    match samples.iter().rposition(|s| s.unsigned_abs() > QUIET) {
        Some(last) => (last + tail).min(samples.len()),
        None => 0,
    }
}

pub fn list() -> Result<String, String> {
    let output = powershell(LIST)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("couldn't start Windows PowerShell: {e}"))?;
    if !output.status.success() {
        let errors = String::from_utf8_lossy(&output.stderr);
        return Err(format!("couldn't list the voices: {}", errors.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_speech_is_refused_with_both_lengths() {
        assert_eq!(fits(3.0, 1.0, 4.0), Ok(()));
        assert_eq!(
            fits(6.417, 0.5, 4.0).unwrap_err(),
            "the speech is 6.42 s long, but the scene is 4.00 s and the line starts at 0.50 s. \
             Shorten the text, speak faster, or make the scene at least 6.92 s"
        );
    }

    #[test]
    fn gemini_errors_say_what_to_do() {
        assert_eq!(
            explain("429 Quota exceeded"),
            "the Gemini limit is used up for now: Quota exceeded"
        );
        assert!(explain("403 bad key").starts_with("Gemini refused the key"));
        assert!(explain("0 no such host").starts_with("Gemini couldn't be reached"));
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
    fn silence_at_the_end_does_not_count() {
        let mut samples = vec![0i16; 48_000];
        samples[10_000] = -5000;
        assert_eq!(spoken(&samples), 12_400);
        assert_eq!(spoken(&[0, 5, -5]), 0);
    }
}
