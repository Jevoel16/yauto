//! Small TOML value types: sizes, lengths, colours.

use serde::de::{Deserialize, Deserializer, Error as _};
use toml::Value;

pub const PRESETS: &[(&str, u32, u32, &str)] = &[
    ("landscape", 1920, 1080, "YouTube, presentations"),
    ("landscape-720", 1280, 720, "smaller, renders faster"),
    ("landscape-4k", 3840, 2160, "slow to render"),
    ("vertical", 1080, 1920, "Shorts, Reels, TikTok"),
    ("vertical-720", 720, 1280, "smaller, renders faster"),
    ("square", 1080, 1080, "feed posts"),
    ("portrait", 1080, 1350, "tall feed posts"),
];
const MAX_SIDE: u32 = 4096;

macro_rules! from_toml {
    ($type:ty, $parse:expr) => {
        impl<'de> Deserialize<'de> for $type {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let value = Value::deserialize(deserializer)?;
                $parse(&value).map_err(D::Error::custom)
            }
        }
    };
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Integer(n) => Some(*n as f64),
        Value::Float(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

/// Canvas size: a preset name, `"1280x720"` or `[1280, 720]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Canvas {
    pub width: u32,
    pub height: u32,
}

fn canvas(value: &Value) -> Result<Canvas, String> {
    let side = |v: &Value| v.as_integer().and_then(|n| u32::try_from(n).ok());
    let size = match value {
        Value::String(name) => PRESETS
            .iter()
            .find(|p| p.0 == name)
            .map(|p| (p.1, p.2))
            .or_else(|| {
                let (w, h) = name.split_once('x')?;
                Some((w.parse().ok()?, h.parse().ok()?))
            }),
        Value::Array(sides) if sides.len() == 2 => side(&sides[0]).zip(side(&sides[1])),
        _ => None,
    };
    let (width, height) = size.ok_or_else(|| {
        format!("{value} isn't a size. Use \"1920x1080\", [1920, 1080] or a name from `videogen presets`")
    })?;
    for side in [width, height] {
        if !(16..=MAX_SIDE).contains(&side) || side % 2 != 0 {
            return Err(format!(
                "{width}x{height} won't work: each side must be an even number from 16 to {MAX_SIDE}"
            ));
        }
    }
    Ok(Canvas { width, height })
}
from_toml!(Canvas, canvas);

/// Pixels (`120`) or a share of the canvas (`"50%"`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Length {
    Px(f32),
    Percent(f32),
}

impl Length {
    pub fn px(self, whole: u32) -> f32 {
        match self {
            Length::Px(px) => px,
            Length::Percent(p) => p / 100.0 * whole as f32,
        }
    }
}

fn length(value: &Value) -> Result<Length, String> {
    let parsed = match value {
        Value::String(text) => text
            .strip_suffix('%')
            .and_then(|n| n.trim().parse::<f32>().ok())
            .filter(|n| n.is_finite())
            .map(Length::Percent),
        other => number(other).map(|n| Length::Px(n as f32)),
    };
    parsed
        .filter(|l| l.px(100).abs() <= 100_000.0)
        .ok_or_else(|| {
            format!("{value} isn't a length. Use pixels like 120 or a share like \"50%\"")
        })
}
from_toml!(Length, length);

/// One number for both directions, or `[across, down]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scale(pub [f32; 2]);

fn scale(value: &Value) -> Result<Scale, String> {
    let pair = match value {
        Value::Array(v) if v.len() == 2 => number(&v[0]).zip(number(&v[1])),
        other => number(other).map(|n| (n, n)),
    };
    pair.filter(|(x, y)| (0.0..=100.0).contains(x) && (0.0..=100.0).contains(y))
        .map(|(x, y)| Scale([x as f32, y as f32]))
        .ok_or_else(|| format!("{value} isn't a scale. Use 0 to 100, or two numbers like [1, 0.5]"))
}
from_toml!(Scale, scale);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Colour(pub [u8; 4]);

fn colour(value: &Value) -> Result<Colour, String> {
    value
        .as_str()
        .and_then(parse_colour)
        .map(Colour)
        .ok_or_else(|| format!("{value} isn't a colour. Use \"#rrggbb\" or \"#rrggbbaa\""))
}
from_toml!(Colour, colour);

pub fn parse_colour(text: &str) -> Option<[u8; 4]> {
    if text.eq_ignore_ascii_case("transparent") {
        return Some([0, 0, 0, 0]);
    }
    let hex = text.strip_prefix('#')?;
    if !matches!(hex.len(), 6 | 8) || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let byte = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    let alpha = if hex.len() == 8 { byte(6)? } else { 255 };
    Some([byte(0)?, byte(2)?, byte(4)?, alpha])
}

/// One colour, or two for a top-to-bottom gradient.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Background {
    pub top: [u8; 4],
    pub bottom: [u8; 4],
}

fn background(value: &Value) -> Result<Background, String> {
    let (top, bottom) = match value {
        Value::Array(pair) if pair.len() == 2 => (colour(&pair[0])?.0, colour(&pair[1])?.0),
        Value::Array(_) => return Err("a gradient needs exactly two colours".into()),
        other => (colour(other)?.0, colour(other)?.0),
    };
    if top[3] != 255 || bottom[3] != 255 {
        return Err("a background can't be see-through. Use \"#rrggbb\"".into());
    }
    Ok(Background { top, bottom })
}
from_toml!(Background, background);

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Value {
        Value::String(s.into())
    }

    #[test]
    fn sizes_come_from_names_text_or_pairs() {
        let vertical = Canvas {
            width: 1080,
            height: 1920,
        };
        assert_eq!(canvas(&text("vertical")), Ok(vertical));
        assert_eq!(canvas(&text("1080x1920")), Ok(vertical));
        assert_eq!(
            canvas(&Value::Array(vec![1080.into(), 1920.into()])),
            Ok(vertical)
        );
        assert!(
            canvas(&text("tall"))
                .unwrap_err()
                .contains("videogen presets")
        );
        assert!(
            canvas(&text("1081x720"))
                .unwrap_err()
                .contains("even number")
        );
        assert!(canvas(&text("9000x720")).is_err());
    }

    #[test]
    fn lengths_are_pixels_or_percent() {
        assert_eq!(length(&Value::Integer(40)).unwrap().px(1000), 40.0);
        assert_eq!(length(&text("25%")).unwrap().px(1000), 250.0);
        for bad in ["25", "x%", "nan%"] {
            assert!(length(&text(bad)).is_err(), "{bad}");
        }
        assert!(length(&Value::Float(f64::INFINITY)).is_err());
    }

    #[test]
    fn colours_and_gradients() {
        assert_eq!(parse_colour("#ff000080"), Some([255, 0, 0, 128]));
        assert_eq!(parse_colour("#fff"), None);
        assert_eq!(parse_colour("#ééé"), None);
        assert!(background(&Value::Array(vec![text("#000000"), text("#ffffff")])).is_ok());
        assert!(
            background(&text("#00000080"))
                .unwrap_err()
                .contains("see-through")
        );
    }
}
