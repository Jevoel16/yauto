use crate::scene::{Align, Font};
use fontdue::{Font as Face, FontSettings};
use tiny_skia::{Pixmap, PremultipliedColorU8};

const SANS: &[u8] = include_bytes!("../assets/fonts/Montserrat-Medium.ttf");
const PIXEL: &[u8] = include_bytes!("../assets/fonts/Silkscreen-Regular.ttf");
/// Silkscreen's own grid: at 8 px every glyph pixel lands on a whole pixel.
pub const PIXEL_GRID: f32 = 8.0;

pub struct Style<'a> {
    pub font: &'a Font,
    pub px: f32,
    pub colour: [u8; 4],
    pub align: Align,
    pub wrap: Option<f32>,
}

/// Text as a see-through picture just big enough to hold it.
pub struct Drawn {
    pub picture: Pixmap,
    /// Where the pen stands before the first character and after each one.
    pub stops: Vec<Stop>,
}

#[derive(Debug, Clone, Copy)]
pub struct Stop {
    pub x: f32,
    pub top: f32,
    pub bottom: f32,
}

/// A loaded font with a style, ready to draw any number of texts.
pub struct Writer<'a> {
    face: Face,
    style: Style<'a>,
    /// Gives every digit this width, so a running counter doesn't shake.
    digit: Option<f32>,
}

impl<'a> Writer<'a> {
    pub fn new(style: Style<'a>, even_digits: bool) -> Result<Self, String> {
        let face = load(style.font)?;
        let digit = even_digits.then(|| {
            let widths = ('0'..='9').map(|c| face.metrics(c, style.px).advance_width);
            widths.fold(0.0, f32::max)
        });
        Ok(Writer { face, style, digit })
    }

    /// Space before a character, and how far the pen moves after it.
    fn advance(&self, last: Option<char>, c: char) -> (f32, f32) {
        let own = self.face.metrics(c, self.style.px).advance_width;
        if let Some(digit) = self.digit
            && c.is_ascii_digit()
        {
            return ((digit - own) / 2.0, digit - (digit - own) / 2.0);
        }
        let kern = last.and_then(|l| self.face.horizontal_kern(l, c, self.style.px));
        (kern.unwrap_or(0.0), own)
    }

    fn width(&self, line: &str) -> f32 {
        let mut last = None;
        line.chars()
            .map(|c| {
                let (before, after) = self.advance(last.replace(c), c);
                before + after
            })
            .sum()
    }

    pub fn draw(&self, text: &str) -> Result<Drawn, String> {
        let (face, px) = (&self.face, self.style.px);
        let missing = |c: &char| !c.is_whitespace() && face.lookup_glyph_index(*c) == 0;
        if let Some(c) = text.chars().find(missing) {
            return Err(format!("text: the font has no '{c}'"));
        }
        let lines = break_lines(text, self.style.wrap, &|line| self.width(line));
        let metrics = face
            .horizontal_line_metrics(px)
            .ok_or("font: it has no horizontal metrics")?;
        let line_h = metrics.new_line_size.max(px).ceil();
        let widths: Vec<f32> = lines.iter().map(|line| self.width(line)).collect();
        let full_w = widths.iter().copied().fold(1.0, f32::max).ceil();
        let full_h = line_h * (lines.len() - 1) as f32 + (metrics.ascent - metrics.descent).ceil();
        let mut picture = Pixmap::new(full_w as u32, full_h.max(1.0) as u32)
            .filter(|p| p.width() <= 16_384 && p.height() <= 16_384)
            .ok_or("text: it's too large to draw. Make font_size smaller or the text shorter")?;

        let mut stops = Vec::new();
        let mut coverage = vec![0u8; (picture.width() * picture.height()) as usize];
        for (i, line) in lines.iter().enumerate() {
            let spare = full_w - widths[i];
            let mut pen = match self.style.align {
                Align::Left => 0.0,
                Align::Center => spare / 2.0,
                Align::Right => spare,
            };
            let top = line_h * i as f32;
            let stop = |x: f32| Stop {
                x,
                top,
                bottom: (top + line_h).min(full_h),
            };
            if i == 0 {
                stops.push(stop(pen));
            }
            let baseline = (metrics.ascent + top).round() as i32;
            let mut last = None;
            for c in line.chars() {
                let (before, after) = self.advance(last.replace(c), c);
                pen += before;
                let (glyph, shades) = face.rasterize(c, px);
                let left = pen.round() as i32 + glyph.xmin;
                let above = baseline - glyph.ymin - glyph.height as i32;
                for (n, shade) in shades.iter().enumerate() {
                    let x = left + (n % glyph.width) as i32;
                    let y = above + (n / glyph.width) as i32;
                    if (0..picture.width() as i32).contains(&x)
                        && (0..picture.height() as i32).contains(&y)
                    {
                        let at = &mut coverage[y as usize * picture.width() as usize + x as usize];
                        *at = (*at).max(*shade);
                    }
                }
                pen += after;
                stops.push(stop(pen));
            }
        }

        let sharp = *self.style.font == Font::Pixel;
        for (pixel, shade) in picture.pixels_mut().iter_mut().zip(coverage) {
            let shade = if sharp {
                u8::from(shade > 127) * 255
            } else {
                shade
            };
            *pixel = premultiply(self.style.colour, shade);
        }
        Ok(Drawn { picture, stops })
    }
}

pub fn premultiply([r, g, b, a]: [u8; 4], shade: u8) -> PremultipliedColorU8 {
    let times = |x: u8, y: u8| ((u32::from(x) * u32::from(y) + 127) / 255) as u8;
    let a = times(a, shade);
    PremultipliedColorU8::from_rgba(times(r, a), times(g, a), times(b, a), a)
        .unwrap_or(PremultipliedColorU8::TRANSPARENT)
}

fn load(font: &Font) -> Result<Face, String> {
    let parse = |bytes: &[u8]| Face::from_bytes(bytes, FontSettings::default());
    match font {
        Font::Sans => parse(SANS).map_err(|e| format!("font: {e}")),
        Font::Pixel => parse(PIXEL).map_err(|e| format!("font: {e}")),
        Font::File(path) => {
            let bytes = std::fs::read(path)
                .map_err(|e| format!("font: couldn't read {}: {e}", path.display()))?;
            parse(&bytes).map_err(|e| format!("font: {} isn't a usable font: {e}", path.display()))
        }
    }
}

/// Keeps written line breaks, then wraps at spaces. A single long word stays whole.
fn break_lines(text: &str, wrap: Option<f32>, width: &dyn Fn(&str) -> f32) -> Vec<String> {
    let mut lines = Vec::new();
    for written in text.trim_matches('\n').lines() {
        let Some(limit) = wrap else {
            lines.push(written.trim_end().to_owned());
            continue;
        };
        let mut line = String::new();
        for word in written.split_whitespace() {
            let longer = if line.is_empty() {
                word.to_owned()
            } else {
                format!("{line} {word}")
            };
            if !line.is_empty() && width(&longer) > limit {
                lines.push(std::mem::replace(&mut line, word.to_owned()));
            } else {
                line = longer;
            }
        }
        lines.push(line);
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    fn style(font: &Font, px: f32) -> Style<'_> {
        Style {
            font,
            px,
            colour: [255, 0, 0, 255],
            align: Align::Center,
            wrap: None,
        }
    }

    fn draw(text: &str, style: Style) -> Result<Pixmap, String> {
        Ok(Writer::new(style, false)?.draw(text)?.picture)
    }

    #[test]
    fn stops_follow_every_character_and_line() {
        let writer = Writer::new(style(&Font::Sans, 20.0), false).unwrap();
        let stops = writer.draw("ab\nc").unwrap().stops;
        assert_eq!(stops.len(), 4);
        assert!(stops[0].x < stops[1].x && stops[1].x < stops[2].x);
        assert!(stops[3].top > stops[2].top);
    }

    #[test]
    fn counters_keep_one_width() {
        let writer = Writer::new(style(&Font::Sans, 40.0), true).unwrap();
        assert!((writer.width("111") - writer.width("808")).abs() < 0.01);
    }

    #[test]
    fn wraps_at_spaces_and_keeps_written_breaks() {
        let by_chars = |s: &str| s.chars().count() as f32;
        assert_eq!(
            break_lines("aa bb cc\ndd", Some(5.0), &by_chars),
            ["aa bb", "cc", "dd"]
        );
        assert_eq!(
            break_lines("a longword b", Some(4.0), &by_chars),
            ["a", "longword", "b"]
        );
        assert_eq!(break_lines("aa bb", None, &by_chars), ["aa bb"]);
    }

    #[test]
    fn draws_coloured_text_that_grows_with_its_size() {
        let small = draw("Hello", style(&Font::Sans, 20.0)).unwrap();
        let large = draw("Hello", style(&Font::Sans, 40.0)).unwrap();
        assert!(large.width() > small.width() * 3 / 2);
        assert!(
            small
                .pixels()
                .iter()
                .any(|p| p.red() == 255 && p.green() == 0)
        );
        assert_eq!(small.pixel(0, 0).unwrap().alpha(), 0);
    }

    #[test]
    fn the_pixel_font_has_no_soft_edges() {
        let picture = draw("Slime", style(&Font::Pixel, PIXEL_GRID)).unwrap();
        assert!(
            picture
                .pixels()
                .iter()
                .all(|p| matches!(p.alpha(), 0 | 255))
        );
    }

    #[test]
    fn names_a_missing_character_or_font() {
        let err = draw("hi \u{1F600}", style(&Font::Sans, 20.0)).unwrap_err();
        assert_eq!(err, "text: the font has no '\u{1F600}'");
        let font = Font::File("nope.ttf".into());
        assert!(
            draw("hi", style(&font, 20.0))
                .unwrap_err()
                .starts_with("font: couldn't read nope.ttf")
        );
    }
}
