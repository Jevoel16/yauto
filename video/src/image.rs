use std::fs::File;
use std::io::{BufReader, BufWriter};
use std::path::Path;
use tiny_skia::{Pixmap, PremultipliedColorU8};

use crate::text::premultiply;

pub fn read_png(path: &Path) -> Result<Pixmap, String> {
    let fail = |e: &dyn std::fmt::Display| format!("couldn't read {}: {e}", path.display());
    let file = File::open(path).map_err(|e| fail(&e))?;
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|e| fail(&e))?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| fail(&"the image is too large"))?;
    let mut data = vec![0; size];
    let info = reader.next_frame(&mut data).map_err(|e| fail(&e))?;
    let mut picture =
        Pixmap::new(info.width, info.height).ok_or_else(|| fail(&"the image is empty"))?;
    let channels = info.color_type.samples();
    for (pixel, raw) in picture
        .pixels_mut()
        .iter_mut()
        .zip(data.chunks_exact(channels))
    {
        let rgba = match *raw {
            [v] => [v, v, v, 255],
            [v, a] => [v, v, v, a],
            [r, g, b] => [r, g, b, 255],
            [r, g, b, a] => [r, g, b, a],
            _ => return Err(fail(&"unexpected colour format")),
        };
        *pixel = premultiply(rgba, 255);
    }
    Ok(picture)
}

/// Writes opaque RGBA pixels, as `Renderer::frame` returns them.
pub fn write_png(path: &Path, width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    let fail = |e: &dyn std::fmt::Display| format!("couldn't write {}: {e}", path.display());
    let file = File::create(path).map_err(|e| fail(&e))?;
    let mut encoder = png::Encoder::new(BufWriter::new(file), width, height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|e| fail(&e))?;
    writer.write_image_data(rgba).map_err(|e| fail(&e))?;
    writer.finish().map_err(|e| fail(&e))
}

/// Averages blocks of pixels, so a large photo shown small doesn't shimmer.
pub fn shrink(from: &Pixmap, width: u32, height: u32) -> Option<Pixmap> {
    let mut to = Pixmap::new(width, height)?;
    let (from_w, from_h) = (from.width() as usize, from.height() as usize);
    let block = |i: usize, small: u32, big: usize| {
        let start = i * big / small as usize;
        start..((i + 1) * big).div_ceil(small as usize).max(start + 1)
    };
    let pixels = from.pixels();
    for (i, out) in to.pixels_mut().iter_mut().enumerate() {
        let xs = block(i % width as usize, width, from_w);
        let mut sum = [0u32; 4];
        let mut count = 0;
        for y in block(i / width as usize, height, from_h) {
            for p in &pixels[y * from_w + xs.start..y * from_w + xs.end] {
                let rgba = [p.red(), p.green(), p.blue(), p.alpha()];
                for (total, v) in sum.iter_mut().zip(rgba) {
                    *total += u32::from(v);
                }
                count += 1;
            }
        }
        let [r, g, b, a] = sum.map(|v| (v / count) as u8);
        *out = PremultipliedColorU8::from_rgba(r, g, b, a)?;
    }
    Some(to)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_round_trip_keeps_colours() {
        let path = std::env::temp_dir().join(format!("videogen-png-{}.png", std::process::id()));
        write_png(&path, 2, 1, &[255, 0, 0, 255, 0, 0, 255, 255]).unwrap();
        let picture = read_png(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!((picture.width(), picture.height()), (2, 1));
        assert_eq!(picture.data(), [255, 0, 0, 255, 0, 0, 255, 255]);
    }

    #[test]
    fn shrink_averages_blocks() {
        let mut big = Pixmap::new(4, 2).unwrap();
        for (i, p) in big.pixels_mut().iter_mut().enumerate() {
            let v = if i % 4 < 2 { 0 } else { 200 };
            *p = premultiply([v, v, v, 255], 255);
        }
        let small = shrink(&big, 2, 1).unwrap();
        assert_eq!(small.data(), [0, 0, 0, 255, 200, 200, 200, 255]);
    }

    #[test]
    fn names_the_file_that_is_missing() {
        let err = read_png(Path::new("no-such.png")).unwrap_err();
        assert!(err.starts_with("couldn't read no-such.png"), "{err}");
    }
}
