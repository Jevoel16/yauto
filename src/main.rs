use std::path::{Path, PathBuf};
use std::process::ExitCode;
use videogen::ffmpeg::{self, Encoder, Tools};
use videogen::render::{Renderer, check_assets};
use videogen::scene::{self, Video};
use videogen::timeline::{Span, show_seconds};
use videogen::{image, values};

const USAGE: &str = "\
Usage:
  videogen check  <scene.toml>                          [--duration T]
  videogen frame  <scene.toml> -o <out.png> --at T      [--duration T]   one frame
  videogen render <scene.toml> -o <out.mp4>             [--duration T]
  videogen presets                                      list the size names

T is seconds (7.5) or frames (225f). --duration replaces the length in the file
and stretches every scene to fit it.";

struct Args {
    command: String,
    spec: PathBuf,
    out: Option<PathBuf>,
    at: Option<Span>,
    duration: Option<Span>,
}

fn main() -> ExitCode {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    if raw.is_empty() || raw.iter().any(|a| a == "-h" || a == "--help") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    if raw[0] == "presets" {
        for (name, width, height, note) in values::PRESETS {
            println!("{name:<15}{:<11}{note}", format!("{width}x{height}"));
        }
        return ExitCode::SUCCESS;
    }
    match parse_args(raw).and_then(run) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("error: {message}");
            ExitCode::FAILURE
        }
    }
}

fn parse_args(raw: Vec<String>) -> Result<Args, String> {
    let mut iter = raw.into_iter();
    let command = iter.next().unwrap_or_default();
    if !matches!(command.as_str(), "check" | "frame" | "render") {
        return Err(format!("unknown command \"{command}\"\n\n{USAGE}"));
    }
    let (mut spec, mut out, mut at, mut duration) = (None, None, None, None);
    while let Some(arg) = iter.next() {
        let mut value = || iter.next().ok_or(format!("{arg} needs a value"));
        match arg.as_str() {
            "-o" | "--out" => out = Some(PathBuf::from(value()?)),
            "--at" => at = Some(Span::parse(&value()?).map_err(|e| format!("--at: {e}"))?),
            "--duration" => {
                duration = Some(Span::parse(&value()?).map_err(|e| format!("--duration: {e}"))?);
            }
            _ if arg.starts_with('-') => return Err(format!("unknown option {arg}\n\n{USAGE}")),
            _ if spec.is_none() => spec = Some(PathBuf::from(arg)),
            _ => return Err(format!("unexpected argument \"{arg}\"\n\n{USAGE}")),
        }
    }
    let spec = spec.ok_or_else(|| format!("{command} needs a scene file\n\n{USAGE}"))?;
    Ok(Args {
        command,
        spec,
        out,
        at,
        duration,
    })
}

fn run(args: Args) -> Result<(), String> {
    let video = scene::load(&args.spec, args.duration)?;
    match args.command.as_str() {
        "check" => check(&video),
        "frame" => frame(&video, &output(&args, "png")?, args.at),
        _ => render(&video, &output(&args, "mp4")?),
    }
}

fn output(args: &Args, extension: &str) -> Result<PathBuf, String> {
    let out = args
        .out
        .clone()
        .ok_or_else(|| format!("{} needs -o <file>", args.command))?;
    if out
        .extension()
        .is_none_or(|e| !e.eq_ignore_ascii_case(extension))
    {
        return Err(format!(
            "{} writes .{extension} files, not {}",
            args.command,
            out.display()
        ));
    }
    Ok(out)
}

fn summary(video: &Video) -> String {
    format!(
        "{}x{}, {} fps, {} frames, {} s",
        video.canvas.width,
        video.canvas.height,
        video.fps,
        video.frames,
        show_seconds(video.frames, video.fps)
    )
}

fn check(video: &Video) -> Result<(), String> {
    check_assets(video)?;
    println!("ok: {}, {} scene(s)", summary(video), video.scenes.len());
    for scene in &video.scenes {
        println!(
            "  {}: {} to {} s, {} frames",
            scene.label,
            show_seconds(scene.slot.start, video.fps),
            show_seconds(scene.slot.end(), video.fps),
            scene.slot.frames
        );
    }
    Ok(())
}

fn frame(video: &Video, out: &Path, at: Option<Span>) -> Result<(), String> {
    let n = match at.ok_or("frame needs --at, for example --at 2.5 or --at 75f")? {
        Span::Frames(n) => n,
        // Any moment inside a frame shows that frame.
        at => (at.seconds(video.fps) * f64::from(video.fps) + 1e-6) as u64,
    };
    if n >= video.frames {
        return Err(format!(
            "--at: frame {n} is past the end, the last one is {}f of {}",
            video.frames - 1,
            summary(video)
        ));
    }
    let mut renderer = Renderer::new(video);
    image::write_png(
        out,
        video.canvas.width,
        video.canvas.height,
        renderer.frame(n)?,
    )?;
    println!("wrote {} (frame {n} of {})", out.display(), video.frames);
    Ok(())
}

fn render(video: &Video, out: &Path) -> Result<(), String> {
    let tools = ffmpeg::find()?;
    check_assets(video)?;
    // A failed render must not leave a half-written file under the real name.
    let part = out.with_extension("part.mp4");
    let result = encode(video, &tools, &part).and_then(|()| verify(video, &tools, &part));
    let measured = match result {
        Ok(measured) => measured,
        Err(message) => {
            let _ = std::fs::remove_file(&part);
            return Err(message);
        }
    };
    std::fs::rename(&part, out).map_err(|e| format!("couldn't write {}: {e}", out.display()))?;
    println!("wrote {} ({})", out.display(), summary(video));
    println!(
        "measured: {} frames, {} s of video",
        measured.frames, measured.video_seconds
    );
    Ok(())
}

fn encode(video: &Video, tools: &Tools, part: &Path) -> Result<(), String> {
    let mut encoder = Encoder::start(tools, video, part)?;
    let mut renderer = Renderer::new(video);
    let mut send = || -> Result<(), String> {
        for n in 0..video.frames {
            encoder.write(renderer.frame(n)?)?;
            let tenth = |n: u64| n * 10 / video.frames;
            if tenth(n + 1) > tenth(n) {
                eprintln!("{}%", tenth(n + 1) * 10);
            }
        }
        Ok(())
    };
    let sent = send();
    encoder.finish(sent)
}

/// Reads the finished file back, so "exact" is measured and not assumed.
fn verify(video: &Video, tools: &Tools, file: &Path) -> Result<ffmpeg::Measured, String> {
    let measured = ffmpeg::measure(tools, file)?;
    let wanted = video.frames as f64 / f64::from(video.fps);
    if measured.frames != video.frames || (measured.video_seconds - wanted).abs() > 1e-3 {
        return Err(format!(
            "the file came out as {} frames and {} s instead of {}",
            measured.frames,
            measured.video_seconds,
            summary(video)
        ));
    }
    Ok(measured)
}
