//! Pixel art: spritegen's text specs and PNG sheets, one picture per frame at 1x.

use crate::image;
use crate::text::premultiply;
use crate::values::parse_colour;
use serde::Deserialize;
use std::path::Path;
use tiny_skia::{IntRect, Pixmap};

const DEFAULT_FPS: u32 = 8;
const MAX_SIDE: usize = 256;

pub struct Sprite {
    pub frames: Vec<Pixmap>,
    pub fps: u32,
}

/// The parts of a spritegen spec that a video needs. Titles and canvas colours are ignored.
#[derive(Deserialize)]
struct RawSpec {
    size: [usize; 2],
    #[serde(default)]
    symmetry: Symmetry,
    fps: Option<u32>,
    palette: toml::Table,
    frames: Vec<RawFrame>,
}

#[derive(Deserialize)]
struct RawFrame {
    name: Option<String>,
    rows: String,
}

#[derive(Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Symmetry {
    #[default]
    None,
    Horizontal,
    Vertical,
    Both,
}

/// `frame_size` cuts a PNG sheet into frames, left to right and top to bottom.
pub fn load(path: &Path, frame_size: Option<[u32; 2]>) -> Result<Sprite, String> {
    let is = |ext: &str| {
        path.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    };
    let in_file = |field: &str, e: String| format!("{field}: {}: {e}", path.display());
    if is("toml") {
        if frame_size.is_some() {
            return Err("frame_size: only a PNG sheet needs this, a spec has its own size".into());
        }
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("file: couldn't read {}: {e}", path.display()))?;
        return parse_spec(&text).map_err(|e| in_file("file", e));
    }
    if !is("png") {
        return Err(format!(
            "file: {} isn't a spritegen .toml or a .png",
            path.display()
        ));
    }
    let sheet = image::read_png(path).map_err(|e| format!("file: {e}"))?;
    let frames = match frame_size {
        Some(size) => cut(&sheet, size).map_err(|e| in_file("frame_size", e))?,
        None => vec![sheet],
    };
    Ok(Sprite {
        frames,
        fps: DEFAULT_FPS,
    })
}

fn cut(sheet: &Pixmap, [w, h]: [u32; 2]) -> Result<Vec<Pixmap>, String> {
    let (sheet_w, sheet_h) = (sheet.width(), sheet.height());
    if w == 0 || h == 0 || sheet_w % w != 0 || sheet_h % h != 0 {
        return Err(format!(
            "{w}x{h} frames don't divide the {sheet_w}x{sheet_h} sheet evenly"
        ));
    }
    (0..sheet_h / h)
        .flat_map(|row| (0..sheet_w / w).map(move |col| (col * w, row * h)))
        .map(|(x, y)| {
            IntRect::from_xywh(x as i32, y as i32, w, h)
                .and_then(|rect| sheet.clone_rect(rect))
                .ok_or_else(|| "the sheet can't be cut".to_owned())
        })
        .collect()
}

fn parse_spec(text: &str) -> Result<Sprite, String> {
    let raw: RawSpec = toml::from_str(text).map_err(|e| e.to_string().trim_end().to_owned())?;
    let [width, height] = raw.size;
    if !(1..=MAX_SIDE).contains(&width) || !(1..=MAX_SIDE).contains(&height) {
        return Err(format!(
            "size {width}x{height} is out of range, use 1 to {MAX_SIDE}"
        ));
    }
    if raw.frames.is_empty() {
        return Err("it has no [[frames]]".into());
    }
    let mut palette = Vec::with_capacity(raw.palette.len());
    for (key, value) in &raw.palette {
        let colour = value.as_str().and_then(parse_colour);
        match (key.chars().next(), key.chars().count(), colour) {
            (Some(c), 1, Some(rgba)) => palette.push((c, rgba)),
            _ => {
                return Err(format!(
                    "palette \"{key}\" needs one character and a \"#rrggbb\" colour"
                ));
            }
        }
    }
    let mut frames = Vec::with_capacity(raw.frames.len());
    for (i, frame) in raw.frames.iter().enumerate() {
        let name = frame
            .name
            .clone()
            .unwrap_or_else(|| format!("frame-{}", i + 1));
        let picture = draw_rows(&frame.rows, width, height, raw.symmetry, &palette);
        frames.push(picture.map_err(|e| format!("frame \"{name}\"{e}"))?);
    }
    Ok(Sprite {
        frames,
        fps: raw.fps.unwrap_or(DEFAULT_FPS).max(1),
    })
}

/// Rows describe only the half (or quarter) that symmetry mirrors.
fn draw_rows(
    rows: &str,
    width: usize,
    height: usize,
    symmetry: Symmetry,
    palette: &[(char, [u8; 4])],
) -> Result<Pixmap, String> {
    let mirror_x = matches!(symmetry, Symmetry::Horizontal | Symmetry::Both);
    let mirror_y = matches!(symmetry, Symmetry::Vertical | Symmetry::Both);
    let written_w = if mirror_x { width.div_ceil(2) } else { width };
    let written_h = if mirror_y { height.div_ceil(2) } else { height };

    let lines: Vec<&str> = rows.trim().lines().map(str::trim).collect();
    if lines.len() != written_h {
        return Err(format!(
            ": expected {written_h} rows, found {}",
            lines.len()
        ));
    }
    let mut colours = Vec::with_capacity(written_w * written_h);
    for (y, line) in lines.iter().enumerate() {
        let count = line.chars().count();
        if count != written_w {
            return Err(format!(
                ", row {}: expected {written_w} pixels, found {count}",
                y + 1
            ));
        }
        for (x, c) in line.chars().enumerate() {
            let known = palette.iter().find(|(key, _)| *key == c).ok_or_else(|| {
                format!(
                    ", row {}, col {}: '{c}' is not in the palette",
                    y + 1,
                    x + 1
                )
            })?;
            colours.push(known.1);
        }
    }

    let mut picture = Pixmap::new(width as u32, height as u32).ok_or(": it has no size")?;
    for (i, pixel) in picture.pixels_mut().iter_mut().enumerate() {
        let (x, y) = (i % width, i / width);
        let x = if x >= written_w { width - 1 - x } else { x };
        let y = if y >= written_h { height - 1 - y } else { y };
        *pixel = premultiply(colours[y * written_w + x], 255);
    }
    Ok(picture)
}

/// Repeats a frame across and down, mirrored left to right when `flip` is set.
pub fn tile(frame: &Pixmap, [across, down]: [u32; 2], flip: bool) -> Option<Pixmap> {
    let (w, h) = (frame.width() as usize, frame.height() as usize);
    let mut out = Pixmap::new(frame.width() * across, frame.height() * down)?;
    let out_w = out.width() as usize;
    for (i, pixel) in out.pixels_mut().iter_mut().enumerate() {
        let (x, y) = (i % out_w % w, i / out_w % h);
        let x = if flip { w - 1 - x } else { x };
        *pixel = frame.pixels()[y * w + x];
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPEC: &str = r##"
size = [3, 2]
symmetry = "horizontal"
fps = 4
title = "ignored"
[palette]
"." = "transparent"
"r" = "#ff0000"
[[frames]]
rows = """
r.
.r
"""
[[frames]]
name = "two"
rows = """
rr
rr
"""
"##;

    fn alphas(picture: &Pixmap) -> Vec<u8> {
        picture.pixels().iter().map(|p| p.alpha() / 255).collect()
    }

    #[test]
    fn reads_a_mirrored_spritegen_spec() {
        let sprite = parse_spec(SPEC).unwrap();
        assert_eq!((sprite.frames.len(), sprite.fps), (2, 4));
        assert_eq!(alphas(&sprite.frames[0]), [1, 0, 1, 0, 1, 0]);
        assert_eq!(alphas(&sprite.frames[1]), [1; 6]);
    }

    #[test]
    fn spec_errors_name_the_frame_and_pixel() {
        let error = |from, to| parse_spec(&SPEC.replacen(from, to, 1)).err().unwrap();
        assert_eq!(
            error("r.\n", "x.\n"),
            "frame \"frame-1\", row 1, col 1: 'x' is not in the palette"
        );
        assert_eq!(
            error("rr\n", "r\n"),
            "frame \"two\", row 1: expected 2 pixels, found 1"
        );
        assert_eq!(
            error("r.\n", ""),
            "frame \"frame-1\": expected 2 rows, found 1"
        );
        assert!(error("#ff0000", "red").starts_with("palette \"r\""));
    }

    #[test]
    fn cuts_sheets_in_reading_order() {
        let sheet = &parse_spec(SPEC).unwrap().frames[0];
        let frames = cut(sheet, [1, 2]).unwrap();
        assert_eq!(
            frames.iter().map(alphas).collect::<Vec<_>>(),
            [[1, 0], [0, 1], [1, 0]]
        );
        assert!(
            cut(sheet, [2, 2])
                .unwrap_err()
                .contains("don't divide the 3x2 sheet")
        );
    }

    #[test]
    fn tiles_repeat_and_flip() {
        let spec = SPEC
            .replace("symmetry = \"horizontal\"", "")
            .replace("[3, 2]", "[2, 2]");
        let spec = spec.replace("r.\n.r", "rr\nr.");
        let frame = &parse_spec(&spec).unwrap().frames[0];
        assert_eq!(
            alphas(&tile(frame, [2, 1], false).unwrap()),
            [1, 1, 1, 1, 1, 0, 1, 0]
        );
        assert_eq!(alphas(&tile(frame, [1, 1], true).unwrap()), [1, 1, 0, 1]);
    }
}
