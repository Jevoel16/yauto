use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn videogen(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_videogen"))
        .args(args)
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .unwrap()
}

/// A folder in the system temp directory that is removed when the test ends.
struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("videogen-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    fn file(&self, name: &str) -> String {
        self.0.join(name).to_str().unwrap().to_owned()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn ok(args: &[&str]) -> String {
    let out = videogen(args);
    let errors = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "{args:?}: {errors}");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

fn error(args: &[&str]) -> String {
    let out = videogen(args);
    assert!(!out.status.success(), "{args:?} should fail");
    String::from_utf8_lossy(&out.stderr).into_owned()
}

#[test]
fn check_describes_the_example() {
    let text = ok(&["check", "examples/intro.toml"]);
    let expected = "ok: 1920x1080, 30 fps, 300 frames, 10 s, 3 scene(s)";
    assert!(text.starts_with(expected), "{text}");
    let text = ok(&["check", "examples/intro.toml", "--duration", "24.5"]);
    assert!(text.contains("735 frames, 24.5 s"), "{text}");
}

#[test]
fn check_accepts_every_example() {
    for entry in std::fs::read_dir("examples").unwrap() {
        let path = entry.unwrap().path();
        // These need a Windows voice and FFmpeg, and have their own tests below.
        let speaks = path
            .file_stem()
            .is_some_and(|name| name == "voice" || name == "footage" || name == "mixed");
        if path.extension().is_some_and(|e| e == "toml") && !speaks {
            assert!(ok(&["check", path.to_str().unwrap()]).starts_with("ok: "));
        }
    }
}

#[test]
fn frame_writes_a_png_and_knows_the_end() {
    let dir = TempDir::new("frame");
    let png = dir.file("a.png");
    ok(&["frame", "examples/intro.toml", "-o", &png, "--at", "2"]);
    assert!(std::fs::read(&png).unwrap().starts_with(b"\x89PNG"));
    let text = error(&["frame", "examples/intro.toml", "-o", &png, "--at", "10"]);
    assert!(text.contains("the last one is 299f"), "{text}");
}

#[test]
fn bad_arguments_explain_themselves() {
    assert!(error(&["play", "x.toml"]).contains("unknown command \"play\""));
    assert!(error(&["check"]).contains("needs a scene file"));
    assert!(error(&["render", "examples/intro.toml"]).contains("needs -o"));
    assert!(error(&["render", "examples/intro.toml", "-o", "a.avi"]).contains("writes .mp4"));
    let text = error(&["check", "examples/intro.toml", "--duration", "10.01"]);
    let nearest = "Nearest: 10 s (\"300f\") or 10.033333 s (\"301f\")";
    assert!(text.contains(nearest), "{text}");
}

#[test]
fn a_missing_ffmpeg_says_how_to_get_it() {
    let dir = TempDir::new("missing");
    let out = Command::new(env!("CARGO_BIN_EXE_videogen"))
        .args(["render", "examples/intro.toml", "-o", &dir.file("a.mp4")])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env_remove("VIDEOGEN_FFMPEG")
        .env("PATH", &dir.0)
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&out.stderr);
    assert!(text.contains("winget install --id Gyan.FFmpeg"), "{text}");
}

/// Decodes the whole file and returns (frames, video seconds, container seconds).
fn probe(file: &str) -> (u64, f64, f64) {
    let tools = videogen::ffmpeg::find().unwrap();
    let out = Command::new(tools.ffprobe)
        .args(["-v", "error", "-count_frames", "-select_streams", "v:0"])
        .args([
            "-show_entries",
            "stream=duration,nb_read_frames:format=duration",
        ])
        .args(["-of", "default=nk=1:nw=1", file])
        .output()
        .unwrap();
    let text = String::from_utf8(out.stdout).unwrap();
    let values: Vec<&str> = text.lines().map(str::trim).collect();
    let [video, frames, container] = values[..] else {
        panic!("unexpected ffprobe output: {text}")
    };
    (
        frames.parse().unwrap(),
        video.parse().unwrap(),
        container.parse().unwrap(),
    )
}

fn assert_length(dir: &TempDir, fps: u32, duration: &str, frames: u64) {
    let spec = dir.file(&format!("{fps}-{frames}.toml"));
    let text = format!(
        "size = \"160x90\"\nfps = {fps}\nduration = {duration}\nstretch = true\n\
         [[scenes]]\nduration = 2\nbackground = \"#203040\"\n\
         [[scenes.items]]\ntype = \"text\"\ntext = \"{fps}\"\n\
         [[scenes]]\nduration = 3\nbackground = \"#804020\"\n\
         transition = {{ type = \"wipe-left\", duration = 0.4 }}\n"
    );
    std::fs::write(&spec, text).unwrap();
    let out = dir.file(&format!("{fps}-{frames}.mp4"));
    ok(&["render", &spec, "-o", &out]);
    let (counted, video, container) = probe(&out);
    let wanted = frames as f64 / f64::from(fps);
    assert_eq!(counted, frames, "{duration} at {fps} fps");
    assert!(
        (video - wanted).abs() < 1e-5,
        "{duration} at {fps} fps: video {video}"
    );
    assert!(
        (container - wanted).abs() < 1.1e-3,
        "{duration} at {fps} fps: file {container}"
    );
    assert!(!Path::new(&out).with_extension("part.mp4").exists());
}

#[test]
#[ignore = "needs FFmpeg"]
fn rendered_files_have_the_exact_length() {
    let dir = TempDir::new("lengths");
    for (fps, duration, frames) in [
        (24, "0.5", 12),
        (24, "\"175f\"", 175),
        (24, "60", 1440),
        (30, "0.5", 15),
        (30, "7.3", 219),
        (30, "60", 1800),
        (60, "0.5", 30),
        (60, "7.3", 438),
        (60, "60", 3600),
    ] {
        assert_length(&dir, fps, duration, frames);
    }
}

#[test]
#[ignore = "needs FFmpeg"]
fn a_twenty_minute_file_has_the_exact_length() {
    let dir = TempDir::new("long");
    assert_length(&dir, 30, "1200", 36_000);
}

/// Decoded samples per channel, and the length the file claims.
fn probe_sound(file: &str) -> (usize, f64) {
    let tools = videogen::ffmpeg::find().unwrap();
    let decoded = Command::new(&tools.ffmpeg)
        .args([
            "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "-",
        ])
        .output()
        .unwrap();
    let measured = videogen::ffmpeg::measure(&tools, Path::new(file)).unwrap();
    (decoded.stdout.len() / 2, measured.audio_seconds.unwrap())
}

#[test]
#[ignore = "needs FFmpeg"]
fn music_is_trimmed_and_looped_to_the_exact_length() {
    let dir = TempDir::new("music");
    let tune = std::env::current_dir()
        .unwrap()
        .join("examples/assets/tune.ogg");
    for (fps, duration, frames) in [
        (24, "0.5", 12u64),
        (24, "\"175f\"", 175),
        (30, "7.3", 219),
        (60, "7.3", 438),
        (30, "60", 1800),
    ] {
        let spec = dir.file("music.toml");
        let text = format!(
            "size = \"64x64\"\nfps = {fps}\nduration = {duration}\n[audio]\nfile = '{}'\n\
             start = 1.5\nfade_out = 0.4\n[[scenes]]\n",
            tune.display()
        );
        std::fs::write(&spec, text).unwrap();
        let out = dir.file("music.mp4");
        ok(&["render", &spec, "-o", &out]);
        let (samples, seconds) = probe_sound(&out);
        assert_eq!(
            samples as u64,
            frames * 48_000 / fps,
            "{duration} at {fps} fps"
        );
        assert!(
            (seconds - frames as f64 / fps as f64).abs() < 1e-3,
            "{duration}: {seconds}"
        );
        assert_eq!(probe(&out).0, frames);
        assert!(!Path::new(&out).with_extension("part.pcm").exists());
    }
}

#[test]
#[ignore = "needs a Windows voice"]
fn speech_has_to_fit_its_scene() {
    let dir = TempDir::new("speech");
    let spec = dir.file("speech.toml");
    let write = |duration: f64, voice: &str| {
        let text = format!(
            "size = \"64x64\"\nfps = 30\nduration = {duration}\n[narrator]\nservice = \"windows\"\n[[scenes]]\nname = \"talk\"\n\
             [scenes.voice]\nname = \"{voice}\"\ntext = \"One, two, three, four, five, six, seven.\"\n"
        );
        std::fs::write(&spec, text).unwrap();
    };
    write(1.0, "");
    let text = error(&["check", &spec]);
    assert!(
        text.contains("scene 1 \"talk\", voice: the speech is "),
        "{text}"
    );
    assert!(text.contains("but the scene is 1.00 s"), "{text}");
    write(9.0, "");
    assert!(ok(&["check", &spec]).contains(" s of speech"));
    write(9.0, "Nobody");
    let text = error(&["check", &spec]);
    assert!(
        text.contains("name: \"Nobody\": no installed voice matches it"),
        "{text}"
    );
}

#[test]
#[ignore = "needs FFmpeg"]
fn a_short_clip_loops_or_freezes_to_fill_its_scene() {
    let dir = TempDir::new("clip");
    let clip = std::env::current_dir()
        .unwrap()
        .join("examples/assets/clip.mp4");
    let scene = |short: &str| {
        format!(
            "size = \"64x48\"\nfps = 30\nduration = 7.3\n[[scenes]]\n[scenes.clip]\n\
             file = '{}'\nshort = \"{short}\"\nvolume = 1\n",
            clip.display()
        )
    };
    let frames = |short: &str, wanted: [u64; 4]| {
        let video = videogen::scene::parse(&scene(short), Path::new(""), None).unwrap();
        let mut renderer = videogen::render::Renderer::new(&video);
        wanted.map(|n| renderer.frame(n).unwrap().to_vec())
    };
    // The clip is 3 s long, which is 90 frames at 30 fps.
    let [a, b, a_again, b_again] = frames("loop", [10, 60, 100, 150]);
    assert!(a == a_again && b == b_again && a != b);
    let [a, last, held, held_on] = frames("freeze", [10, 89, 90, 218]);
    assert!(a != last && last == held && held == held_on);

    for short in ["loop", "freeze"] {
        let (spec, out) = (dir.file("clip.toml"), dir.file("clip.mp4"));
        std::fs::write(&spec, scene(short)).unwrap();
        ok(&["render", &spec, "-o", &out]);
        assert_eq!(probe(&out).0, 219);
        assert_eq!(probe_sound(&out).0, 350_400);
    }

    let spec = dir.file("late.toml");
    std::fs::write(&spec, scene("loop").replace("volume = 1", "start = 9")).unwrap();
    let text = error(&["check", &spec]);
    assert!(
        text.contains("scene 1, clip, file: ") && text.contains("no picture after 9 s"),
        "{text}"
    );
}

#[test]
#[ignore = "needs FFmpeg and a Windows voice"]
fn the_voice_and_footage_examples_are_valid() {
    ok(&["check", "examples/voice.toml"]);
    ok(&["check", "examples/footage.toml"]);
    ok(&["check", "examples/mixed.toml"]);
}

#[test]
#[ignore = "needs FFmpeg"]
fn recorded_lines_are_measured_and_missing_ones_are_named() {
    let dir = TempDir::new("recorded");
    let tune = std::env::current_dir()
        .unwrap()
        .join("examples/assets/tune.ogg");
    let spec = dir.file("own.toml");
    let write = |duration: u32, voice: &str| {
        let text = format!(
            "size = \"64x64\"\nfps = 30\nduration = {duration}\n[narrator]\nservice = \"gemini\"\n\
             [[scenes]]\n[scenes.voice]\n{voice}\n"
        );
        std::fs::write(&spec, text).unwrap();
    };
    write(9, &format!("file = '{}'", tune.display()));
    assert!(ok(&["check", &spec]).contains("s of speech"));
    write(5, &format!("file = '{}'", tune.display()));
    assert!(error(&["check", &spec]).contains("but the scene is 5.00 s"));
    write(9, "text = \"Hello\"");
    assert!(error(&["check", &spec]).contains("Run `videogen narrate`"));
}
