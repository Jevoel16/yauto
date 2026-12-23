//! Turns the video's voice lines into sound: made lines, recordings and Windows voices.

use crate::audio::{RATE, Speech};
use crate::cast::Take;
use crate::ffmpeg::{self, Reader};
use crate::scene::{Speaker, Video};
use crate::timeline::show_seconds;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const SPEAK: &str = include_str!("speak.ps1");
const LIST: &str = "Add-Type -AssemblyName System.Speech; \
    (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | \
    Where-Object { $_.Enabled } | \
    ForEach-Object { $_.VoiceInfo.Name + ' (' + $_.VoiceInfo.Culture + ', ' + $_.VoiceInfo.Gender + ')' }";
/// Samples quieter than this count as silence at the end of a line.
const QUIET: u16 = 200;

/// Speaks every voice-over in the video and checks that each one fits its scene.
pub fn speak_all(video: &Video) -> Result<Vec<Speech>, String> {
    let rank = complete_rank(video);
    let mut lines: Vec<Speech> = Vec::new();
    for scene in &video.scenes {
        let Some(voice) = &scene.voice else { continue };
        let fail = |e: String| format!("{}, voice: {e}", scene.label);
        let samples = match &voice.speaker {
            Speaker::Windows { name, rate } => windows(name, *rate, &voice.text),
            Speaker::Recording(file) => recording(file),
            Speaker::Made(takes) => match rank {
                Some(rank) => recording(&takes[rank].saved).map(|sound| level(sound, &takes[rank])),
                None => Err("the voice lines haven't been made yet. Run `videogen narrate` on the scene file".into()),
            },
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

/// The best service that has made every line. One narrator reads the whole video.
fn complete_rank(video: &Video) -> Option<usize> {
    let made: Vec<&[Take]> = video
        .scenes
        .iter()
        .filter_map(|scene| match &scene.voice.as_ref()?.speaker {
            Speaker::Made(takes) => Some(takes.as_slice()),
            _ => None,
        })
        .collect();
    (0..made.first()?.len()).find(|&rank| made.iter().all(|takes| takes[rank].saved.is_file()))
}

/// Brings a line to the loudness of its mood, so soft lines stay soft whoever reads them.
fn level(samples: Vec<i16>, take: &Take) -> Vec<i16> {
    let power = |block: &[i16]| {
        block
            .iter()
            .map(|s| (f64::from(*s) / 32_768.0).powi(2))
            .sum::<f64>()
            / block.len() as f64
    };
    let blocks: Vec<f64> = samples.chunks(RATE as usize * 3 / 100).map(power).collect();
    let loudest = blocks.iter().copied().fold(0.0, f64::max);
    let spoken: Vec<f64> = blocks
        .into_iter()
        .filter(|p| *p > loudest * 0.0144)
        .collect();
    let now = 10.0 * (spoken.iter().sum::<f64>() / spoken.len().max(1) as f64 + 1e-12).log10();
    let peak = samples
        .iter()
        .map(|s| f64::from(s.unsigned_abs()))
        .fold(1.0, f64::max)
        / 32_768.0;
    let gain = 10f64
        .powf((take.delivery().level - now) / 20.0)
        .min(0.9 / peak);
    samples
        .into_iter()
        .map(|s| (f64::from(s) * gain) as i16)
        .collect()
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

pub fn powershell(script: &str) -> Command {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let program = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut command = Command::new(program);
    command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    command
}

pub struct Reply {
    pub code: Option<i32>,
    pub bytes: Vec<u8>,
    pub errors: String,
}

/// The scripts never change. Everything else goes in on stdin, so it can't run as a command.
pub fn run(mut command: Command, input: &str) -> Result<Reply, String> {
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

pub fn recording(file: &Path) -> Result<Vec<i16>, String> {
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
    fn moods_set_the_loudness_of_a_line() {
        use crate::cast::{Mood, Narrator, Request, takes};
        let loudness = |mood| {
            let line = Request {
                text: "Hi",
                name: "",
                style: "",
                mood: Some(mood),
                rate: None,
            };
            let take = takes(&Narrator::default(), &line, Path::new(""))
                .unwrap()
                .remove(0);
            let tone = (0..48_000)
                .map(|i| if i % 100 < 50 { 3000 } else { -3000 })
                .collect();
            20.0 * (f64::from(level(tone, &take)[0]) / 32_768.0).log10()
        };
        assert!((loudness(Mood::Sad) - Mood::Sad.delivery().level).abs() < 0.1);
        assert!((loudness(Mood::Excited) - Mood::Excited.delivery().level).abs() < 0.1);
    }

    #[test]
    fn silence_at_the_end_does_not_count() {
        let mut samples = vec![0i16; 48_000];
        samples[10_000] = -5000;
        assert_eq!(spoken(&samples), 12_400);
        assert_eq!(spoken(&[0, 5, -5]), 0);
    }
}
