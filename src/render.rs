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
            stage.paint(n - scenes[*i].slot.start);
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
}
