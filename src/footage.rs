//! A video clip from disk that fills its scene frame by frame.

use crate::ffmpeg::{self, Reader, Tools};
use crate::scene::{Clip, Short};
use crate::values::Canvas;

pub struct Footage<'a> {
    clip: &'a Clip,
    tools: Tools,
    canvas: Canvas,
    fps: u32,
    /// `None` once the clip is frozen on its last frame.
    reader: Option<Reader>,
    frame: Vec<u8>,
    shown: u64,
}

impl<'a> Footage<'a> {
    pub fn open(clip: &'a Clip, canvas: Canvas, fps: u32) -> Result<Self, String> {
        let tools = ffmpeg::find()?;
        let reader = Some(Reader::video(&tools, clip, canvas, fps)?);
        let frame = vec![0; canvas.width as usize * canvas.height as usize * 4];
        let mut footage = Footage {
            clip,
            tools,
            canvas,
            fps,
            reader,
            frame,
            shown: 0,
        };
        if !footage.read()? {
            let file = clip.file.display();
            return Err(format!("{file} has no picture after {} s", clip.skip));
        }
        Ok(footage)
    }

    /// RGBA pixels for scene frame `n`. Frames can only be asked for in order.
    pub fn frame(&mut self, n: u64) -> Result<&[u8], String> {
        while self.shown < n && self.reader.is_some() {
            if !self.read()? {
                match self.clip.short {
                    Short::Freeze => self.reader = None,
                    Short::Loop => {
                        let again = Reader::video(&self.tools, self.clip, self.canvas, self.fps)?;
                        self.reader = Some(again);
                        self.read()?;
                    }
                }
            }
            self.shown += 1;
        }
        Ok(&self.frame)
    }

    /// False when the clip has run out. The last frame then stays as it was.
    fn read(&mut self) -> Result<bool, String> {
        let Some(reader) = &mut self.reader else {
            return Ok(false);
        };
        let mut next = vec![0; self.frame.len()];
        if reader.read(&mut next)? < next.len() {
            return Ok(false);
        }
        self.frame = next;
        Ok(true)
    }
}

/// Draws a frame over the background. Bars around a clip are see-through.
pub fn cover(canvas: &mut [u8], frame: &[u8]) {
    let pixels = canvas
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(frame.as_chunks::<4>().0);
    for (under, over) in pixels.filter(|(_, over)| over[3] == 255) {
        *under = *over;
    }
}
