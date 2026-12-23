//! Draws one scene, frame by frame.

use crate::anim::{Pose, fade, pose_at, progress};
use crate::footage::{self, Footage};
use crate::image;
use crate::scene::{Camera, Count, Font, Item, Kind, Live, Scene};
use crate::soft;
use crate::sprite;
use crate::text::{PIXEL_GRID, Stop, Style, Writer};
use crate::values::{Background, Canvas};
use tiny_skia::{
    Color, FillRule, FilterQuality, GradientStop, IntRect, LinearGradient, Paint, Path,
    PathBuilder, Pixmap, PixmapPaint, Point, Rect, SpreadMode, Transform,
};

pub struct Stage<'a> {
    background: Pixmap,
    label: &'a str,
    footage: Option<Footage<'a>>,
    camera: &'a Camera,
    centre: [f32; 2],
    actors: Vec<Actor<'a>>,
    canvas: Pixmap,
    fps: f64,
}

/// An item with its text, image or shape ready to draw.
struct Actor<'a> {
    item: &'a Item,
    art: Art<'a>,
    size: [f32; 2],
    /// Blurred pictures drawn first, each moved by its offset.
    halos: Vec<(Art<'a>, [f32; 2])>,
}

enum Art<'a> {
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
        /// Empty border around the picture, in canvas pixels.
        pad: f32,
    },
    Typed {
        picture: Pixmap,
        stops: Vec<Stop>,
        density: f32,
        quality: FilterQuality,
        seconds: f64,
        cursor: Option<[u8; 4]>,
    },
    Counter {
        writer: Writer<'a>,
        template: &'a str,
        count: &'a Count,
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
        let zooms = scene.camera.moves.iter().filter_map(|m| m.scale);
        let closest = zooms
            .chain([scene.camera.base.scale])
            .flatten()
            .fold(1.0, f32::max);
        let actors = scene
            .items
            .iter()
            .map(|item| prepare(item, closest).map_err(|e| format!("{}, {e}", item.label)))
            .collect::<Result<_, _>>()?;
        Ok(Stage {
            background,
            label: &scene.label,
            footage,
            camera: &scene.camera,
            centre: [canvas.width as f32 / 2.0, canvas.height as f32 / 2.0],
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
        let camera = pose_at(self.camera.base, &self.camera.moves, t);
        for actor in &self.actors {
            let view = look(&camera, self.centre, actor.item.depth);
            actor.draw(&mut self.canvas, t, view)?;
        }
        Ok(())
    }

    pub fn pixels(&self) -> &[u8] {
        self.canvas.data()
    }
}

/// The camera as a transform. A lower `depth` makes far things move less.
fn look(camera: &Pose, centre: [f32; 2], depth: f32) -> Transform {
    let toward = |i: usize| centre[i] + (camera.at[i] - centre[i]) * depth;
    let zoom = |i: usize| (1.0 + (camera.scale[i] - 1.0) * depth).max(0.0);
    Transform::from_translate(centre[0], centre[1])
        .pre_rotate(-camera.rotate * depth)
        .pre_scale(zoom(0), zoom(1))
        .pre_translate(-toward(0), -toward(1))
}

impl Actor<'_> {
    fn draw(&self, canvas: &mut Pixmap, t: f64, view: Transform) -> Result<(), String> {
        let (item, copies) = (self.item, &self.item.copies);
        for i in 0..copies.count {
            let n = i as f32;
            let copy = view
                .pre_concat(Transform::from_translate(
                    copies.step[0] * n,
                    copies.step[1] * n,
                ))
                .pre_concat(Transform::from_rotate_at(
                    copies.turn * n,
                    copies.around[0],
                    copies.around[1],
                ));
            // Later copies run on a clock that is a little behind.
            let own = t - copies.delay * f64::from(i);
            // Half a millisecond of slack keeps rounded times on the intended frame.
            if own + 5e-4 < item.start || t + 5e-4 >= item.end {
                continue;
            }
            let pose = pose_at(item.base, &item.moves, own);
            let shown = fade(item.start, item.end, item.fade_in, 0.0, own)
                * fade(item.start, item.end, 0.0, item.fade_out, t);
            if pose.opacity * shown <= 0.0 || pose.scale.contains(&0.0) {
                continue;
            }
            self.draw_once(canvas, own - item.start, &pose, pose.opacity * shown, copy)?;
        }
        Ok(())
    }

    fn draw_once(
        &self,
        canvas: &mut Pixmap,
        since: f64,
        pose: &Pose,
        opacity: f32,
        view: Transform,
    ) -> Result<(), String> {
        let item = self.item;
        let place = |offset: [f32; 2], size: [f32; 2]| {
            view.pre_translate(pose.at[0] + offset[0], pose.at[1] + offset[1])
                .pre_rotate(pose.rotate)
                .pre_scale(pose.scale[0], pose.scale[1])
                .pre_translate(-item.anchor[0] * size[0], -item.anchor[1] * size[1])
        };
        for (halo, offset) in &self.halos {
            halo.draw(canvas, since, opacity, place(*offset, self.size));
        }
        if let Art::Counter {
            writer,
            template,
            count,
            density,
            quality,
        } = &self.art
        {
            let text = count.text(template, since + item.start);
            let picture = writer
                .draw(&text)
                .map_err(|e| format!("{}, {e}", item.label))?
                .picture;
            let size = [
                picture.width() as f32 / density,
                picture.height() as f32 / density,
            ];
            draw_picture(
                canvas,
                &picture,
                *density,
                *quality,
                opacity,
                place([0.0; 2], size),
            );
            return Ok(());
        }
        self.art
            .draw(canvas, since, opacity, place([0.0; 2], self.size));
        Ok(())
    }
}

impl Art<'_> {
    /// `since` is how long the item has been on screen, `place` puts its top left corner.
    fn draw(&self, canvas: &mut Pixmap, since: f64, opacity: f32, place: Transform) {
        match self {
            Art::Shape { path, colour } => {
                let paint = solid(*colour, opacity);
                canvas.fill_path(path, &paint, FillRule::Winding, place, None);
            }
            Art::Picture {
                frames,
                fps,
                density,
                quality,
                pad,
            } => {
                let step = (since.max(0.0) * f64::from(*fps) + 1e-3) as usize;
                let picture = &frames[step % frames.len()];
                draw_picture(
                    canvas,
                    picture,
                    *density,
                    *quality,
                    opacity,
                    place.pre_translate(-pad, -pad),
                );
            }
            Art::Typed {
                picture,
                stops,
                density,
                quality,
                seconds,
                cursor,
            } => {
                let last = stops.len() - 1;
                let typed = progress(0.0, *seconds, since + 5e-4) * last as f32 + 1e-3;
                let typed = (typed as usize).min(last);
                if typed == last {
                    draw_picture(canvas, picture, *density, *quality, opacity, place);
                    return;
                }
                let Stop { x, top, bottom } = stops[typed];
                // Everything above the current line, then the line up to the pen.
                for (y, w, h) in [(0.0, picture.width() as f32, top), (top, x, bottom - top)] {
                    let part = IntRect::from_xywh(0, y as i32, w.round() as u32, h as u32)
                        .and_then(|rect| picture.clone_rect(rect));
                    if let Some(part) = part {
                        let place = place.pre_translate(0.0, y / density);
                        draw_picture(canvas, &part, *density, *quality, opacity, place);
                    }
                }
                let height = (bottom - top) / density;
                let bar = Rect::from_xywh(
                    x / density,
                    (top / density) + height * 0.12,
                    height * 0.09,
                    height * 0.76,
                );
                if let (Some(colour), Some(bar)) = (cursor, bar) {
                    canvas.fill_rect(bar, &solid(*colour, opacity), place, None);
                }
            }
            // Its text changes every frame, so `draw_once` draws it.
            Art::Counter { .. } => {}
        }
    }
}

fn solid([r, g, b, a]: [u8; 4], opacity: f32) -> Paint<'static> {
    let mut paint = Paint {
        anti_alias: true,
        ..Paint::default()
    };
    paint.set_color_rgba8(r, g, b, (f32::from(a) * opacity).round() as u8);
    paint
}

fn draw_picture(
    canvas: &mut Pixmap,
    picture: &Pixmap,
    density: f32,
    quality: FilterQuality,
    opacity: f32,
    place: Transform,
) {
    let paint = PixmapPaint {
        opacity,
        quality,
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
    canvas.draw_pixmap(0, 0, picture.as_ref(), &paint, place, None);
}

/// A blurred copy of an item, in one colour for glows and shadows.
fn soften(
    art: &Art,
    size: [f32; 2],
    blur: f32,
    colour: Option<[u8; 4]>,
) -> Result<Art<'static>, String> {
    // Blurred edges need few pixels, so a wide blur is drawn small and scaled up.
    let density = (8.0 / blur.max(1.0)).min(1.0);
    let pad = (blur * 1.5).ceil() + 2.0;
    let side = |length: f32| ((length + pad * 2.0) * density).ceil() as u32;
    let (count, fps) = match art {
        Art::Picture { frames, fps, .. } => (frames.len(), *fps),
        _ => (1, 1),
    };
    let mut frames = Vec::with_capacity(count);
    for i in 0..count {
        let mut picture = Pixmap::new(side(size[0]), side(size[1]))
            .filter(|p| p.width() <= 8192 && p.height() <= 8192)
            .ok_or("blur: the item is too large to blur")?;
        let place = Transform::from_scale(density, density).pre_translate(pad, pad);
        art.draw(&mut picture, i as f64 / f64::from(fps), 1.0, place);
        if let Some(colour) = colour {
            soft::tint(&mut picture, colour);
        }
        soft::blur(&mut picture, (blur * density * 0.47).round() as usize);
        frames.push(picture);
    }
    Ok(Art::Picture {
        frames,
        fps,
        density,
        quality: FilterQuality::Bilinear,
        pad,
    })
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

fn prepare(item: &Item, closest: f32) -> Result<Actor<'_>, String> {
    // Pictures are made for their largest moment, so growing text stays crisp.
    let largest = item
        .moves
        .iter()
        .filter_map(|m| m.scale)
        .chain([item.base.scale])
        .flatten()
        .fold(0.0, f32::max)
        * (1.0 + (closest - 1.0) * item.depth);
    let smooth = |pixmap: Pixmap, density: f32| Art::Picture {
        frames: vec![pixmap],
        fps: 1,
        density,
        quality: FilterQuality::Bilinear,
        pad: 0.0,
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
            live,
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
            let quality = match font {
                Font::Pixel => FilterQuality::Nearest,
                _ => FilterQuality::Bilinear,
            };
            let style = Style {
                font,
                px,
                colour: *colour,
                align: *align,
                wrap: wrap.map(|w| w * density),
            };
            let writer = Writer::new(style, matches!(live, Live::Count(_)))?;
            if let Live::Count(count) = live {
                // Drawn once now, so a missing character shows up before rendering.
                writer.draw(&count.text(text, count.start))?;
                let art = Art::Counter {
                    writer,
                    template: text,
                    count,
                    density,
                    quality,
                };
                return Ok(Actor {
                    item,
                    art,
                    size: [0.0; 2],
                    halos: Vec::new(),
                });
            }
            let drawn = writer.draw(text)?;
            let picture = drawn.picture;
            let size = [
                picture.width() as f32 / density,
                picture.height() as f32 / density,
            ];
            let art = match live {
                Live::Typing { seconds, cursor } => Art::Typed {
                    picture,
                    stops: drawn.stops,
                    density,
                    quality,
                    seconds: *seconds,
                    cursor: *cursor,
                },
                _ => Art::Picture {
                    frames: vec![picture],
                    fps: 1,
                    density,
                    quality,
                    pad: 0.0,
                },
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
                pad: 0.0,
            };
            (size, art)
        }
    };
    let halos = item
        .halos
        .iter()
        .map(|h| Ok((soften(&art, size, h.blur, Some(h.colour))?, h.offset)))
        .collect::<Result<_, String>>()?;
    let art = match item.blur {
        b if b > 0.0 => soften(&art, size, b, None)?,
        _ => art,
    };
    Ok(Actor {
        item,
        art,
        size,
        halos,
    })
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
