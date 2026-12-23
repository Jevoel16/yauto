//! Blurred pictures for glows, shadows and out-of-focus items.

use tiny_skia::{Pixmap, PremultipliedColorU8};

/// Three box blurs in a row look like a smooth (Gaussian) one.
pub fn blur(picture: &mut Pixmap, radius: usize) {
    if radius == 0 {
        return;
    }
    let (width, height) = (picture.width() as usize, picture.height() as usize);
    for _ in 0..3 {
        for y in 0..height {
            pass(picture.pixels_mut(), y * width, 1, width, radius);
        }
        for x in 0..width {
            pass(picture.pixels_mut(), x, width, height, radius);
        }
    }
}

/// Averages each pixel with its neighbours along one row or column.
fn pass(
    pixels: &mut [PremultipliedColorU8],
    first: usize,
    step: usize,
    count: usize,
    radius: usize,
) {
    let rgba = |p: PremultipliedColorU8| [p.red(), p.green(), p.blue(), p.alpha()].map(u32::from);
    let line: Vec<[u32; 4]> = (0..count).map(|i| rgba(pixels[first + i * step])).collect();
    let window = (radius * 2 + 1) as u32;
    let mut sum = [0u32; 4];
    let mut slide = |i: usize, enters: bool| {
        if let Some(pixel) = line.get(i) {
            for (total, v) in sum.iter_mut().zip(pixel) {
                *total = if enters { *total + v } else { *total - v };
            }
        }
        sum
    };
    for i in 0..radius {
        slide(i, true);
    }
    for i in 0..count {
        let [r, g, b, a] = slide(i + radius, true).map(|v| ((v + window / 2) / window) as u8);
        if let Some(pixel) = PremultipliedColorU8::from_rgba(r, g, b, a) {
            pixels[first + i * step] = pixel;
        }
        if i >= radius {
            slide(i - radius, false);
        }
    }
}

/// Keeps the shape of a picture and replaces its colour.
pub fn tint(picture: &mut Pixmap, colour: [u8; 4]) {
    for pixel in picture.pixels_mut() {
        *pixel = crate::text::premultiply(colour, pixel.alpha());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blur_spreads_evenly_and_keeps_the_total() {
        let mut picture = Pixmap::new(41, 41).unwrap();
        picture.pixels_mut()[20 * 41 + 20] = crate::text::premultiply([255; 4], 255);
        for (i, p) in picture.pixels_mut().iter_mut().enumerate() {
            if (15..26).contains(&(i % 41)) && (15..26).contains(&(i / 41)) {
                *p = crate::text::premultiply([255; 4], 255);
            }
        }
        blur(&mut picture, 3);
        let alpha = |x, y| picture.pixel(x, y).unwrap().alpha();
        assert!(alpha(20, 20) > 180 && alpha(13, 20) > 0 && alpha(0, 0) == 0);
        assert_eq!(alpha(13, 20), alpha(27, 20));
        assert_eq!(alpha(20, 13), alpha(13, 20));
        let total: u32 = picture.pixels().iter().map(|p| u32::from(p.alpha())).sum();
        assert!(total.abs_diff(121 * 255) < 1000, "{total}");
    }
}
