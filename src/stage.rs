//! Draws one scene, frame by frame.

use crate::anim::{fade, pose_at};
use crate::footage::{self, Footage};
use crate::image;
use crate::scene::{Font, Item, Kind, Scene};
use crate::sprite;
use crate::text::{self, PIXEL_GRID, Style};
use crate::values::{Background, Canvas};
use tiny_skia::{
    Color, FillRule, FilterQuality, GradientStop, LinearGradient, Paint, Path, PathBuilder, Pixmap,
    PixmapPaint, Point, Rect, SpreadMode, Transform,
};

pub struct Stage<'a> {
    background: Pixmap,
    label: &'a str,
    footage: Option<Footage<'a>>,
    actors: Vec<Actor<'a>>,
    canvas: Pixmap,
    fps: f64,
}

/// An item with its text, image or shape ready to draw.
struct Actor<'a> {
    item: &'a Item,
    art: Art,
    size: [f32; 2],
}

enum Art {
    Shape {
        path: Path,
        colour: [u8; 4],
    },
    /// `density` is how many picture pixels cover one canvas pixel.
    Picture {
        frames: Vec<Pixmap>,
        fps: u32,
        density: f32,
        quality: FilterQuality,
    },
}

impl<'a> Stage<'a> {
    pub fn new(scene: &'a Scene, canvas: Canvas, fps: u32) -> Result<Self, String> {
        let blank = || Pixmap::new(canvas.width, canvas.height).ok_or("the canvas is too large");
        let mut background = blank()?;
        paint_background(&mut background, scene.background);
        let footage = scene
            .clip
            .as_ref()
            .map(|clip| Footage::open(clip, canvas, fps))
            .transpose();
        let footage = footage.map_err(|e| format!("{}, clip, file: {e}", scene.label))?;
        let actors = scene
            .items
            .iter()
            .map(|item| prepare(item).map_err(|e| format!("{}, {e}", item.label)))
            .collect::<Result<_, _>>()?;
        Ok(Stage {
            background,
            label: &scene.label,
            footage,
            actors,
            canvas: blank()?,
            fps: f64::from(fps),
        })
    }

    /// Paints frame `n` of this scene.
    pub fn paint(&mut self, n: u64) -> Result<(), String> {
        self.canvas
            .data_mut()
            .copy_from_slice(self.background.data());
        if let Some(footage) = &mut self.footage {
            let frame = footage
                .frame(n)
                .map_err(|e| format!("{}, clip, file: {e}", self.label))?;
            footage::cover(self.canvas.data_mut(), frame);
        }
        let t = n as f64 / self.fps;
        for actor in &self.actors {
            actor.draw(&mut self.canvas, t);
        }
        Ok(())
    }

    pub fn pixels(&self) -> &[u8] {
        self.canvas.data()
    }
}

impl Actor<'_> {
    fn draw(&self, canvas: &mut Pixmap, t: f64) {
        let item = self.item;
        // Half a millisecond of slack keeps rounded times on the intended frame.
        if t + 5e-4 < item.start || t + 5e-4 >= item.end {
            return;
        }
        let pose = pose_at(item.base, &item.moves, t);
        let opacity = pose.opacity * fade(item.start, item.end, item.fade_in, item.fade_out, t);
        if opacity <= 0.0 || pose.scale.contains(&0.0) {
            return;
        }
        let place = Transform::from_translate(pose.at[0], pose.at[1])
            .pre_rotate(pose.rotate)
            .pre_scale(pose.scale[0], pose.scale[1])
            .pre_translate(
                -item.anchor[0] * self.size[0],
                -item.anchor[1] * self.size[1],
            );
        match &self.art {
            Art::Shape {
                path,
                colour: [r, g, b, a],
            } => {
                let mut paint = Paint {
                    anti_alias: true,
                    ..Paint::default()
                };
                paint.set_color_rgba8(*r, *g, *b, (f32::from(*a) * opacity).round() as u8);
                canvas.fill_path(path, &paint, FillRule::Winding, place, None);
            }
            Art::Picture {
                frames,
                fps,
                density,
                quality,
            } => {
                let step = ((t - item.start).max(0.0) * f64::from(*fps) + 1e-3) as usize;
                let pixmap = &frames[step % frames.len()];
                let paint = PixmapPaint {
                    opacity,
                    quality: *quality,
                    ..PixmapPaint::default()
                };
                let place = place.pre_scale(1.0 / density, 1.0 / density);
                let place = match quality {
                    FilterQuality::Nearest => Transform {
                        tx: place.tx.round(),
                        ty: place.ty.round(),
                        ..place
                    },
                    _ => place,
                };
                canvas.draw_pixmap(0, 0, pixmap.as_ref(), &paint, place, None);
            }
        }
    }
}

fn paint_background(canvas: &mut Pixmap, background: Background) {
    let colour = |[r, g, b, a]: [u8; 4]| Color::from_rgba8(r, g, b, a);
    canvas.fill(colour(background.top));
    if background.top == background.bottom {
        return;
    }
    let (width, height) = (canvas.width() as f32, canvas.height() as f32);
    let shader = LinearGradient::new(
        Point::from_xy(0.0, 0.0),
        Point::from_xy(0.0, height),
        vec![
            GradientStop::new(0.0, colour(background.top)),
            GradientStop::new(1.0, colour(background.bottom)),
        ],
        SpreadMode::Pad,
        Transform::identity(),
    );
    if let (Some(shader), Some(all)) = (shader, Rect::from_xywh(0.0, 0.0, width, height)) {
        let paint = Paint {
            shader,
            ..Paint::default()
        };
        canvas.fill_rect(all, &paint, Transform::identity(), None);
    }
}

fn prepare(item: &Item) -> Result<Actor<'_>, String> {
    // Pictures are made for their largest moment, so growing text stays crisp.
    let largest = item
        .moves
        .iter()
        .filter_map(|m| m.scale)
        .chain([item.base.scale])
        .flatten()
        .fold(0.0, f32::max);
    let smooth = |pixmap: Pixmap, density: f32| Art::Picture {
        frames: vec![pixmap],
        fps: 1,
        density,
        quality: FilterQuality::Bilinear,
    };
    let (size, art) = match &item.kind {
        Kind::Rect {
            size,
            radius,
            colour,
        } => {
            let path = rounded_rect(size[0], size[1], *radius).ok_or("size: it can't be drawn")?;
            (
                *size,
                Art::Shape {
                    path,
                    colour: *colour,
                },
            )
        }
        Kind::Circle { radius, colour } => {
            let path = PathBuilder::from_circle(*radius, *radius, *radius)
                .ok_or("radius: it can't be drawn")?;
            (
                [radius * 2.0; 2],
                Art::Shape {
                    path,
                    colour: *colour,
                },
            )
        }
        Kind::Text {
            text,
            font,
            size,
            colour,
            align,
            wrap,
        } => {
            let density = match font {
                Font::Pixel => 1.0 / (size / PIXEL_GRID).round().max(1.0),
                _ => largest.clamp(1.0, 8.0),
            };
            let px = if *font == Font::Pixel {
                PIXEL_GRID
            } else {
                size * density
            };
            let style = Style {
                font,
                px,
                colour: *colour,
                align: *align,
                wrap: wrap.map(|w| w * density),
            };
            let pixmap = text::draw(text, &style)?;
            let size = [
                pixmap.width() as f32 / density,
                pixmap.height() as f32 / density,
            ];
            let art = match font {
                Font::Pixel => Art::Picture {
                    frames: vec![pixmap],
                    fps: 1,
                    density,
                    quality: FilterQuality::Nearest,
                },
                _ => smooth(pixmap, density),
            };
            (size, art)
        }
        Kind::Image { file, width } => {
            let full = image::read_png(file).map_err(|e| format!("file: {e}"))?;
            let shown = width.unwrap_or(full.width() as f32);
            let height = shown * full.height() as f32 / full.width() as f32;
            let needed = |side: f32| (side * largest).ceil().max(1.0) as u32;
            let pixmap = if needed(shown) < full.width() {
                image::shrink(&full, needed(shown), needed(height))
                    .ok_or("width: the image can't be drawn this small")?
            } else {
                full
            };
            let density = pixmap.width() as f32 / shown;
            ([shown, height], smooth(pixmap, density))
        }
        Kind::Sprite {
            file,
            pixel,
            frame_size,
            frames,
            fps,
            flip,
            tile,
        } => {
            let sprite = sprite::load(file, *frame_size)?;
            let count = sprite.frames.len();
            let all: Vec<usize> = (1..=count).collect();
            let chosen = if frames.is_empty() { &all } else { frames };
            let mut pictures = Vec::with_capacity(chosen.len());
            for n in chosen {
                let frame = n
                    .checked_sub(1)
                    .and_then(|i| sprite.frames.get(i))
                    .ok_or_else(|| {
                        format!("frames: there is no frame {n}, the sprite has {count}")
                    })?;
                pictures
                    .push(sprite::tile(frame, *tile, *flip).ok_or("tile: it's too large to draw")?);
            }
            let side = |px: u32| (px * pixel) as f32;
            let size = [side(pictures[0].width()), side(pictures[0].height())];
            let art = Art::Picture {
                frames: pictures,
                fps: fps.unwrap_or(sprite.fps),
                density: 1.0 / *pixel as f32,
                quality: FilterQuality::Nearest,
            };
            (size, art)
        }
    };
    Ok(Actor { item, art, size })
}

fn rounded_rect(w: f32, h: f32, radius: f32) -> Option<Path> {
    let r = radius.min(w / 2.0).min(h / 2.0);
    if r <= 0.0 {
        return Some(PathBuilder::from_rect(Rect::from_xywh(0.0, 0.0, w, h)?));
    }
    // Distance of the curve handles that makes a cubic follow a quarter circle.
    let k = r * (1.0 - 0.552_284_8);
    let mut path = PathBuilder::new();
    path.move_to(r, 0.0);
    path.line_to(w - r, 0.0);
    path.cubic_to(w - k, 0.0, w, k, w, r);
    path.line_to(w, h - r);
    path.cubic_to(w, h - k, w - k, h, w - r, h);
    path.line_to(r, h);
    path.cubic_to(k, h, 0.0, h - k, 0.0, h - r);
    path.line_to(0.0, r);
    path.cubic_to(0.0, k, k, 0.0, r, 0.0);
    path.close();
    path.finish()
}
