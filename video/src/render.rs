//! Turns a checked `Video` into frames, one at a time.

use crate::scene::Video;
use crate::stage::Stage;
use crate::transition;

pub struct Renderer<'a> {
    video: &'a Video,
    /// Only scenes on screen are kept, so memory doesn't grow with the length.
    open: Vec<(usize, Stage<'a>)>,
    mixed: Vec<u8>,
}

impl<'a> Renderer<'a> {
    pub fn new(video: &'a Video) -> Self {
        Renderer {
            video,
            open: Vec::new(),
            mixed: Vec::new(),
        }
    }

    /// Opaque RGBA pixels of frame `n`, counted from 0.
    pub fn frame(&mut self, n: u64) -> Result<&[u8], String> {
        let scenes = &self.video.scenes;
        let on = |i: &usize| (scenes[*i].slot.start..scenes[*i].slot.end()).contains(&n);
        self.open.retain(|(i, _)| on(i));
        for i in (0..scenes.len()).filter(on) {
            if !self.open.iter().any(|(open, _)| *open == i) {
                let stage = Stage::new(&scenes[i], self.video.canvas, self.video.fps)?;
                self.open.push((i, stage));
            }
        }
        self.open.sort_by_key(|(i, _)| *i);
        for (i, stage) in &mut self.open {
            stage.paint(n - scenes[*i].slot.start)?;
        }
        match self.open.as_slice() {
            [(_, only)] => Ok(only.pixels()),
            [(_, old), (i, new)] => {
                let slot = scenes[*i].slot;
                let p = (n - slot.start + 1) as f32 / (slot.transition + 1) as f32;
                let width = self.video.canvas.width as usize;
                self.mixed.resize(new.pixels().len(), 0);
                transition::mix(
                    scenes[*i].transition,
                    p,
                    width,
                    old.pixels(),
                    new.pixels(),
                    &mut self.mixed,
                );
                Ok(&self.mixed)
            }
            other => Err(format!(
                "frame {n} has {} scenes on screen, expected 1 or 2",
                other.len()
            )),
        }
    }
}

/// Loads every font and image once, so a missing file shows up before rendering.
pub fn check_assets(video: &Video) -> Result<(), String> {
    for scene in &video.scenes {
        Stage::new(scene, video.canvas, video.fps)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::parse;
    use std::path::Path;

    const RED_TO_BLUE: &str = r##"
size = "32x16"
fps = 10
duration = 1.5
[[scenes]]
duration = 1
background = "#ff0000"
[[scenes]]
duration = 1
background = "#0000ff"
transition = { type = "fade", duration = 0.5 }
[[scenes.items]]
type = "rect"
size = [8, 8]
at = [4, 4]
start = 0.8
"##;

    fn pixel(renderer: &mut Renderer, n: u64, x: usize, y: usize) -> [u8; 3] {
        let at = (y * 32 + x) * 4;
        let frame = renderer.frame(n).unwrap();
        [frame[at], frame[at + 1], frame[at + 2]]
    }

    #[test]
    fn frames_follow_the_timeline() {
        let video = parse(RED_TO_BLUE, Path::new(""), None).unwrap();
        let mut renderer = Renderer::new(&video);
        assert_eq!(pixel(&mut renderer, 0, 20, 10), [255, 0, 0]);
        assert_eq!(pixel(&mut renderer, 4, 20, 10), [255, 0, 0]);
        // Five overlapping frames, so the third is the halfway mix.
        assert_eq!(pixel(&mut renderer, 7, 20, 10), [128, 0, 128]);
        assert_eq!(pixel(&mut renderer, 10, 20, 10), [0, 0, 255]);
        assert_eq!(pixel(&mut renderer, 12, 4, 4), [0, 0, 255]);
        assert_eq!(pixel(&mut renderer, 13, 4, 4), [255, 255, 255]);
        assert_eq!(pixel(&mut renderer, 14, 9, 9), [0, 0, 255]);
        assert!(renderer.frame(15).is_err());
    }

    #[test]
    fn a_missing_image_is_reported_with_its_item() {
        let text =
            format!("{RED_TO_BLUE}\n[[scenes.items]]\ntype = \"image\"\nfile = \"gone.png\"\n");
        let video = parse(&text, Path::new("pics"), None).unwrap();
        let err = check_assets(&video).unwrap_err();
        assert!(
            err.starts_with("scene 2, item 2 (image), file: couldn't read"),
            "{err}"
        );
        assert!(err.contains("gone.png"), "{err}");
    }

    #[test]
    fn sprites_animate_and_keep_hard_edges() {
        let folder = std::env::temp_dir().join(format!("videogen-sprite-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let spec = "size = [2, 1]\nfps = 5\n[palette]\n\"a\" = \"#ff0000\"\n\"b\" = \"#00ff00\"\n\
                    [[frames]]\nrows = \"ab\"\n[[frames]]\nrows = \"ba\"\n";
        std::fs::write(folder.join("two.toml"), spec).unwrap();
        let text = "size = \"32x16\"\nfps = 10\nduration = 1\n[[scenes]]\n[[scenes.items]]\n\
                    type = \"sprite\"\nfile = \"two.toml\"\npixel = 6\nat = [3.4, 2]\nanchor = \"top-left\"\n";
        let video = parse(text, &folder, None).unwrap();
        let mut renderer = Renderer::new(&video);
        let row = |renderer: &mut Renderer, n| (0..32).map(|x| pixel(renderer, n, x, 5)).collect();
        let picture = |a: [u8; 3], b: [u8; 3]| {
            let mut row = vec![[0u8; 3]; 32];
            row[3..9].fill(a);
            row[9..15].fill(b);
            row
        };
        let (red, green) = ([255, 0, 0], [0, 255, 0]);
        let first: Vec<[u8; 3]> = row(&mut renderer, 1);
        let second: Vec<[u8; 3]> = row(&mut renderer, 2);
        std::fs::remove_dir_all(&folder).unwrap();
        assert_eq!(first, picture(red, green));
        assert_eq!(second, picture(green, red));
    }

    fn scene(body: &str) -> Video {
        let text = format!("size = \"32x16\"\nfps = 10\nduration = 1\n[[scenes]]\n{body}");
        parse(&text, Path::new(""), None).unwrap()
    }

    fn lit(renderer: &mut Renderer, n: u64) -> usize {
        let frame = renderer.frame(n).unwrap();
        frame
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|p| p[0] > 100)
            .count()
    }

    #[test]
    fn typing_reveals_the_text_and_a_counter_changes_it() {
        let video = scene(
            "[[scenes.items]]\ntype = \"text\"\ntext = \"IIII\"\nfont_size = 12\ntyping = 0.8\n",
        );
        let mut renderer = Renderer::new(&video);
        let shown = [0, 2, 4, 8, 9].map(|n| lit(&mut renderer, n));
        assert_eq!(shown[0], 0);
        assert!(
            shown[1] > 0 && shown[1] < shown[2] && shown[2] < shown[3],
            "{shown:?}"
        );
        assert_eq!(shown[3], shown[4]);

        let video = scene(
            "[[scenes.items]]\ntype = \"text\"\ntext = \"{}\"\nfont_size = 12\ncount = { from = 1, to = 8 }\n",
        );
        let mut renderer = Renderer::new(&video);
        assert!(lit(&mut renderer, 9) > lit(&mut renderer, 0));
    }

    #[test]
    fn copies_step_and_start_later() {
        let video = scene(
            "[[scenes.items]]\ntype = \"rect\"\nsize = [4, 4]\nat = [4, 8]\n\
             copies = { count = 3, step = [10, 0], delay = 0.2 }\n",
        );
        let mut renderer = Renderer::new(&video);
        assert_eq!([0, 2, 4].map(|n| lit(&mut renderer, n)), [16, 32, 48]);
        assert_eq!(pixel(&mut renderer, 5, 24, 8), [255, 255, 255]);
    }

    #[test]
    fn a_camera_moves_near_items_more_than_far_ones() {
        let item = "[[scenes.items]]\ntype = \"rect\"\nsize = [4, 4]\n";
        let video = scene(&format!(
            "camera = {{ at = [22, 8] }}\n{item}at = [16, 4]\n{item}at = [16, 12]\ndepth = 0\n"
        ));
        let mut renderer = Renderer::new(&video);
        assert_eq!(pixel(&mut renderer, 0, 10, 4), [255, 255, 255]);
        assert_eq!(pixel(&mut renderer, 0, 16, 12), [255, 255, 255]);
        let video = scene(&format!("camera = {{ scale = 2 }}\n{item}"));
        assert_eq!(lit(&mut Renderer::new(&video), 0), 64);
    }

    #[test]
    fn a_glow_reaches_past_the_item() {
        let item = "[[scenes.items]]\ntype = \"rect\"\nsize = [6, 6]\ncolour = \"#ff0000\"\n";
        let plain = scene(item);
        let glowing = scene(&format!("{item}glow = {{ blur = 6 }}\n"));
        assert_eq!(pixel(&mut Renderer::new(&plain), 0, 20, 8), [0, 0, 0]);
        let [r, g, b] = pixel(&mut Renderer::new(&glowing), 0, 20, 8);
        assert!(r > 20 && g == 0 && b == 0, "{r} {g} {b}");
    }
}
