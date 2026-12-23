//! Mixes music and speech into one track with exactly as many samples as the video needs.

use crate::ffmpeg::{Reader, Tools};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

pub const RATE: u32 = 48_000;
const BLOCK: usize = 480;
/// Seconds the music takes to get quiet before speech, and to come back after it.
const DUCK_IN: f64 = 0.3;
const DUCK_OUT: f64 = 0.6;

/// One spoken line, mono. `start` is a sample position in the video.
pub struct Speech {
    pub start: u64,
    pub samples: Vec<i16>,
    pub volume: f32,
}

impl Speech {
    pub fn end(&self) -> u64 {
        self.start + self.samples.len() as u64
    }
}

/// Sound from a file, placed on the video. Positions are samples, fades are seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Track {
    /// Starts error messages, such as `audio`.
    pub label: String,
    pub file: PathBuf,
    /// Seconds to skip at the start of the file.
    pub skip: f64,
    /// Seconds to use after that. `None` plays to the end of the file.
    pub length: Option<f64>,
    pub looped: bool,
    pub volume: f32,
    /// Volume left while someone speaks, 0 to 1.
    pub duck: f32,
    pub start: u64,
    pub end: u64,
    pub fade_in: f64,
    pub fade_out: f64,
}

impl Track {
    /// Volume at one sample, before ducking.
    fn gain(&self, at: u64) -> f32 {
        let since = (at - self.start) as f64 / f64::from(RATE);
        let left = (self.end - at) as f64 / f64::from(RATE);
        let part = |time: f64, fade: f64| if time < fade { time / fade } else { 1.0 };
        self.volume * (part(since, self.fade_in) * part(left, self.fade_out)) as f32
    }
}

/// 0 while nobody speaks, 1 during speech, sliding in between.
fn speaking(speeches: &[Speech], at: u64) -> f32 {
    let at = at as f64 / f64::from(RATE);
    speeches
        .iter()
        .map(|speech| {
            let start = speech.start as f64 / f64::from(RATE);
            let end = speech.end() as f64 / f64::from(RATE);
            let before = 1.0 - (start - at).max(0.0) / DUCK_IN;
            let after = 1.0 - (at - end).max(0.0) / DUCK_OUT;
            before.min(after).max(0.0) as f32
        })
        .fold(0.0, f32::max)
}

/// Samples per channel in a video of this many frames.
pub fn sample_count(frames: u64, fps: u32) -> u64 {
    (frames * u64::from(RATE) + u64::from(fps) / 2) / u64::from(fps)
}

/// Writes 16-bit stereo PCM, `total` samples per channel, a block at a time.
pub fn mix(
    tools: &Tools,
    tracks: &[Track],
    speeches: &[Speech],
    total: u64,
    out: &Path,
) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("couldn't write {}: {e}", out.display());
    let mut file = BufWriter::new(File::create(out).map_err(fail)?);
    let mut players: Vec<Player> = tracks
        .iter()
        .map(|t| Player {
            track: t,
            reader: None,
        })
        .collect();
    let mut at = 0;
    while at < total {
        let count = BLOCK.min((total - at) as usize);
        let mut block = [[0f32; 2]; BLOCK];
        let (quiet_from, quiet_to) = (
            speaking(speeches, at),
            speaking(speeches, at + BLOCK as u64),
        );
        for player in &mut players {
            player.add(tools, &mut block[..count], at, [quiet_from, quiet_to])?;
        }
        for speech in speeches {
            for (i, sample) in block[..count].iter_mut().enumerate() {
                let index = (at + i as u64).checked_sub(speech.start);
                if let Some(v) = index.and_then(|i| speech.samples.get(i as usize)) {
                    let v = f32::from(*v) / 32_768.0 * speech.volume;
                    *sample = [sample[0] + v, sample[1] + v];
                }
            }
        }
        for value in block[..count].iter().flatten() {
            let value = (value.clamp(-1.0, 1.0) * 32_767.0) as i16;
            file.write_all(&value.to_le_bytes()).map_err(fail)?;
        }
        at += count as u64;
    }
    file.flush().map_err(fail)
}

struct Player<'a> {
    track: &'a Track,
    reader: Option<Reader>,
}

impl Player<'_> {
    fn add(
        &mut self,
        tools: &Tools,
        block: &mut [[f32; 2]],
        at: u64,
        quiet: [f32; 2],
    ) -> Result<(), String> {
        let track = self.track;
        let from = track.start.max(at);
        let to = track.end.min(at + block.len() as u64);
        if from >= to {
            // Closes FFmpeg once the track is over.
            if at >= track.end {
                self.reader = None;
            }
            return Ok(());
        }
        let mut bytes = vec![0u8; (to - from) as usize * 8];
        self.fill(tools, &mut bytes)?;
        for (i, stereo) in bytes.as_chunks::<8>().0.iter().enumerate() {
            let here = from + i as u64;
            let slot = (here - at) as usize;
            let slide = slot as f32 / BLOCK as f32;
            let quiet = quiet[0] + (quiet[1] - quiet[0]) * slide;
            let gain = track.gain(here) * (1.0 - quiet * (1.0 - track.duck));
            let [a, b, c, d, e, f, g, h] = *stereo;
            block[slot][0] += f32::from_le_bytes([a, b, c, d]) * gain;
            block[slot][1] += f32::from_le_bytes([e, f, g, h]) * gain;
        }
        Ok(())
    }

    /// Reads on, starting the file again when it runs out. Without a loop the rest stays silent.
    fn fill(&mut self, tools: &Tools, bytes: &mut [u8]) -> Result<(), String> {
        let track = self.track;
        let fail = |e: String| format!("{}, file: {e}", track.label);
        let mut filled = 0;
        while filled < bytes.len() {
            let fresh = self.reader.is_none();
            if fresh {
                let reader =
                    Reader::sound(tools, &track.file, track.skip, track.length).map_err(fail)?;
                self.reader = Some(reader);
            }
            let Some(reader) = &mut self.reader else {
                break;
            };
            let read = reader.read(&mut bytes[filled..]).map_err(fail)?;
            filled += read;
            if filled == bytes.len() || (!fresh && !track.looped) {
                break;
            }
            if fresh && read == 0 {
                return Err(fail(format!(
                    "{} has no sound after {} s",
                    track.file.display(),
                    track.skip
                )));
            }
            if track.looped {
                self.reader = None;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn speech(start: f64, seconds: f64) -> Speech {
        let at = |s: f64| (s * f64::from(RATE)) as u64;
        Speech {
            start: at(start),
            samples: vec![0; at(seconds) as usize],
            volume: 1.0,
        }
    }

    #[test]
    fn sample_counts_match_the_video_length() {
        assert_eq!(sample_count(300, 30), 480_000);
        assert_eq!(sample_count(175, 24), 350_000);
        assert_eq!(sample_count(12, 24), 24_000);
        assert_eq!(sample_count(1, 7), 6857);
    }

    #[test]
    fn music_gets_quiet_around_speech() {
        let lines = [speech(2.0, 1.0), speech(6.0, 1.0)];
        let quiet = |s: f64| speaking(&lines, (s * f64::from(RATE)) as u64);
        assert_eq!(
            [quiet(1.0), quiet(2.0), quiet(2.5), quiet(3.0), quiet(4.5)],
            [0.0, 1.0, 1.0, 1.0, 0.0]
        );
        assert!((quiet(1.85) - 0.5).abs() < 0.01);
        assert!((quiet(3.3) - 0.5).abs() < 0.01);
    }

    #[test]
    fn tracks_fade_at_both_ends() {
        let track = Track {
            label: "audio".into(),
            file: "a.wav".into(),
            skip: 0.0,
            length: None,
            looped: true,
            volume: 0.5,
            duck: 0.2,
            start: 48_000,
            end: 48_000 * 5,
            fade_in: 1.0,
            fade_out: 2.0,
        };
        let gain = |s: f64| track.gain((s * f64::from(RATE)) as u64);
        assert_eq!(
            [gain(1.0), gain(1.5), gain(2.5), gain(4.0), gain(5.0)],
            [0.0, 0.25, 0.5, 0.25, 0.0]
        );
    }
}
