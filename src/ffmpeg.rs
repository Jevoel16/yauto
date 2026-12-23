//! Everything that starts FFmpeg. Arguments are passed as a list, never through a shell.

use crate::audio::RATE;
use crate::scene::{Clip, Fit, Video};
use crate::values::Canvas;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::thread::JoinHandle;

pub const SETTING: &str = "VIDEOGEN_FFMPEG";

#[derive(Debug)]
pub struct Tools {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

/// Looks at the `VIDEOGEN_FFMPEG` folder if it is set, otherwise at PATH.
pub fn find() -> Result<Tools, String> {
    if let Some(folder) = std::env::var_os(SETTING) {
        return in_folder(Path::new(&folder)).ok_or_else(|| {
            format!(
                "{SETTING} is set to {}, but that folder doesn't hold ffmpeg and ffprobe",
                Path::new(&folder).display()
            )
        });
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .filter(|folder| folder.is_absolute())
        .find_map(|folder| in_folder(&folder))
        .ok_or_else(|| {
            format!(
                "FFmpeg isn't installed, or isn't on PATH. Install it with\n  \
                 winget install --id Gyan.FFmpeg --exact --source winget\n\
                 then open a new terminal. Or set {SETTING} to the folder that holds ffmpeg and ffprobe"
            )
        })
}

fn in_folder(folder: &Path) -> Option<Tools> {
    let tool = |name: &str| {
        let file = folder.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        file.is_file().then_some(file)
    };
    Some(Tools {
        ffmpeg: tool("ffmpeg")?,
        ffprobe: tool("ffprobe")?,
    })
}

/// An FFmpeg process that takes raw frames on stdin and writes an MP4.
pub struct Encoder {
    child: Child,
    stdin: ChildStdin,
    errors: JoinHandle<String>,
}

impl Encoder {
    /// `sound` is a raw PCM file written by `audio::mix`.
    pub fn start(
        tools: &Tools,
        video: &Video,
        sound: Option<&Path>,
        out: &Path,
    ) -> Result<Self, String> {
        let size = format!("{}x{}", video.canvas.width, video.canvas.height);
        let fps = video.fps.to_string();
        let rate = RATE.to_string();
        let mut command = Command::new(&tools.ffmpeg);
        command
            .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"])
            .args([
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb0",
                "-s",
                &size,
                "-framerate",
                &fps,
            ])
            .args(["-i", "pipe:0"]);
        if let Some(sound) = sound {
            command
                .args(["-f", "s16le", "-ar", &rate, "-ac", "2", "-i"])
                .arg(sound)
                .args(["-map", "0:v", "-map", "1:a", "-c:a", "aac", "-b:a", "192k"]);
        }
        let mut child = command
            .args([
                "-vf",
                "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
            ])
            .args(["-c:v", "libx264", "-preset", "fast", "-crf", "18"])
            // Halves the memory FFmpeg needs at 1080p, for a small loss of speed.
            .args(["-threads", "4", "-rc-lookahead", "15"])
            .args([
                "-colorspace",
                "bt709",
                "-color_primaries",
                "bt709",
                "-color_trc",
                "bt709",
            ])
            .args(["-movflags", "+faststart", "-f", "mp4"])
            .arg(out)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("couldn't start {}: {e}", tools.ffmpeg.display()))?;
        let stdin = child.stdin.take().ok_or("couldn't open FFmpeg's input")?;
        let errors = collect_errors(&mut child)?;
        Ok(Encoder {
            child,
            stdin,
            errors,
        })
    }

    pub fn write(&mut self, rgba: &[u8]) -> Result<(), String> {
        self.stdin.write_all(rgba).map_err(|e| e.to_string())
    }

    /// Closes the input and waits for the file. `sent` is how the writing went.
    pub fn finish(mut self, sent: Result<(), String>) -> Result<(), String> {
        drop(self.stdin);
        let status = self
            .child
            .wait()
            .map_err(|e| format!("FFmpeg didn't finish: {e}"))?;
        let errors = self.errors.join().unwrap_or_default();
        if !status.success() {
            return Err(format!("FFmpeg failed ({status}): {errors}"));
        }
        sent
    }
}

/// Reads FFmpeg's messages on the side, so a full pipe can't block it.
fn collect_errors(child: &mut Child) -> Result<JoinHandle<String>, String> {
    let mut stderr = child
        .stderr
        .take()
        .ok_or("couldn't open FFmpeg's error output")?;
    Ok(std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stderr.read_to_end(&mut text);
        String::from_utf8_lossy(&text).trim().to_owned()
    }))
}

/// An FFmpeg process that decodes a file to raw data on stdout.
pub struct Reader {
    child: Child,
    stdout: ChildStdout,
    errors: Option<JoinHandle<String>>,
}

impl Reader {
    /// Stereo 32-bit float samples at `RATE`. `skip` and `length` are seconds in the file.
    pub fn sound(
        tools: &Tools,
        file: &Path,
        skip: f64,
        length: Option<f64>,
    ) -> Result<Self, String> {
        let rate = RATE.to_string();
        let output = ["-map", "0:a:0", "-ac", "2", "-ar", &rate, "-f", "f32le"];
        Reader::start(tools, file, skip, length, &output)
    }

    /// RGBA frames at the video's own size and speed.
    pub fn video(tools: &Tools, clip: &Clip, canvas: Canvas, fps: u32) -> Result<Self, String> {
        let (w, h) = (canvas.width, canvas.height);
        let fit = match clip.fit {
            Fit::Cover => {
                format!("scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}")
            }
            Fit::Contain => format!(
                "scale={w}:{h}:force_original_aspect_ratio=decrease,format=rgba,\
                 pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black@0"
            ),
        };
        // The first scale turns non-square pixels into square ones.
        let filter = format!("fps={fps},scale=iw*sar:ih,setsar=1,{fit}");
        let output = [
            "-map", "0:v:0", "-vf", &filter, "-pix_fmt", "rgba", "-f", "rawvideo",
        ];
        Reader::start(tools, &clip.file, clip.skip, clip.length, &output)
    }

    fn start(
        tools: &Tools,
        file: &Path,
        skip: f64,
        length: Option<f64>,
        output: &[&str],
    ) -> Result<Self, String> {
        if !file.is_file() {
            return Err(format!("couldn't find {}", file.display()));
        }
        let mut child = Command::new(&tools.ffmpeg)
            .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
            // Only local files: a playlist can't make FFmpeg open the network.
            .args(["-protocol_whitelist", "file,pipe", "-ss", &skip.to_string()])
            .args(length.iter().flat_map(|l| ["-t".to_owned(), l.to_string()]))
            .arg("-i")
            .arg(file)
            .args(output)
            .arg("pipe:1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("couldn't start {}: {e}", tools.ffmpeg.display()))?;
        let stdout = child.stdout.take().ok_or("couldn't open FFmpeg's output")?;
        let errors = Some(collect_errors(&mut child)?);
        Ok(Reader {
            child,
            stdout,
            errors,
        })
    }

    /// Fills as much of `buffer` as the file has left and returns how much that was.
    pub fn read(&mut self, buffer: &mut [u8]) -> Result<usize, String> {
        let mut filled = 0;
        while filled < buffer.len() {
            match self.stdout.read(&mut buffer[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        if filled < buffer.len()
            && let Some(errors) = self.errors.take()
        {
            let status = self.child.wait().map_err(|e| e.to_string())?;
            let errors = errors.join().unwrap_or_default();
            if !status.success() {
                return Err(format!("FFmpeg couldn't read it: {errors}"));
            }
        }
        Ok(filled)
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Lengths read back from a finished file.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Measured {
    pub frames: u64,
    pub video_seconds: f64,
    pub audio_seconds: Option<f64>,
}

pub fn measure(tools: &Tools, file: &Path) -> Result<Measured, String> {
    let output = Command::new(&tools.ffprobe)
        .args(["-v", "error", "-count_packets"])
        .args([
            "-show_entries",
            "stream=codec_type,duration,nb_read_packets",
        ])
        .args(["-of", "compact=p=0"])
        .arg(file)
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("couldn't start {}: {e}", tools.ffprobe.display()))?;
    if !output.status.success() {
        let errors = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "couldn't measure {}: {}",
            file.display(),
            errors.trim()
        ));
    }
    Ok(parse_measured(&String::from_utf8_lossy(&output.stdout)))
}

fn parse_measured(text: &str) -> Measured {
    let mut measured = Measured::default();
    for line in text.lines() {
        let field = |name: &str| {
            line.trim()
                .split('|')
                .filter_map(|pair| pair.split_once('='))
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value)
        };
        let seconds = field("duration").and_then(|d| d.parse().ok());
        match field("codec_type") {
            Some("video") => {
                measured.frames = field("nb_read_packets")
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(0);
                measured.video_seconds = seconds.unwrap_or(0.0);
            }
            Some("audio") => measured.audio_seconds = seconds,
            _ => {}
        }
    }
    measured
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_ffprobe_output() {
        let text = "codec_type=video|duration=7.300000|nb_read_packets=219\r\n\
                    codec_type=audio|duration=7.300000|nb_read_packets=344\r\n";
        let expected = Measured {
            frames: 219,
            video_seconds: 7.3,
            audio_seconds: Some(7.3),
        };
        assert_eq!(parse_measured(text), expected);
    }

    #[test]
    fn a_folder_without_the_tools_is_not_accepted() {
        assert!(in_folder(Path::new("src")).is_none());
    }
}
