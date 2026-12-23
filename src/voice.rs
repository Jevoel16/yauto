//! Speech from the voices built into Windows, through PowerShell and System.Speech.

use crate::audio::{RATE, Speech};
use crate::scene::{Video, Voice};
use crate::timeline::show_seconds;
use std::io::Write;
use std::path::PathBuf;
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
    let mut lines: Vec<Speech> = Vec::new();
    for scene in &video.scenes {
        let Some(voice) = &scene.voice else { continue };
        let fail = |e: String| format!("{}, voice: {e}", scene.label);
        let samples = speak(voice).map_err(fail)?;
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
         Shorten the text, raise rate, or make the scene at least {:.2} s",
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

/// The script never changes. The text goes in on stdin, so it can't run as a command.
fn speak(voice: &Voice) -> Result<Vec<i16>, String> {
    let mut child = powershell(SPEAK)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("couldn't start Windows PowerShell: {e}"))?;
    let input = format!("{}\n{}\n{}", voice.name, voice.rate, voice.text);
    let sent = match child.stdin.take() {
        Some(mut stdin) => stdin.write_all(input.as_bytes()),
        None => Ok(()),
    };
    let output = child
        .wait_with_output()
        .map_err(|e| format!("speech failed: {e}"))?;
    let errors = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    match output.status.code() {
        Some(0) => sent.map_err(|e| format!("speech failed: {e}"))?,
        Some(3) => return Err(format!("name: \"{}\": {errors}", voice.name)),
        _ => return Err(format!("Windows couldn't read the text: {errors}")),
    }
    let mut samples: Vec<i16> = output
        .stdout
        .as_chunks::<2>()
        .0
        .iter()
        .map(|b| i16::from_le_bytes(*b))
        .collect();
    samples.truncate(spoken(&samples));
    if samples.is_empty() {
        return Err("text: the voice said nothing. It needs words to read".into());
    }
    Ok(samples)
}

/// Length without the silence Windows adds at the end, plus a short tail.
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
             Shorten the text, raise rate, or make the scene at least 6.92 s"
        );
    }

    #[test]
    fn silence_at_the_end_does_not_count() {
        let mut samples = vec![0i16; 48_000];
        samples[10_000] = -5000;
        assert_eq!(spoken(&samples), 12_400);
        assert_eq!(spoken(&[0, 5, -5]), 0);
    }
}
