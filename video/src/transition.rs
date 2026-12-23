use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Transition {
    Fade,
    /// Down to black, then up into the next scene.
    Black,
    SlideLeft,
    SlideRight,
    SlideUp,
    SlideDown,
    WipeLeft,
    WipeRight,
}

/// Mixes two RGBA frames of the same size into `out`. `p` runs from 0 (old) to 1 (new).
pub fn mix(kind: Transition, p: f32, width: usize, old: &[u8], new: &[u8], out: &mut [u8]) {
    let row = width * 4;
    let height = out.len() / row;
    let eased = p * p * (3.0 - 2.0 * p);
    let across = (eased * width as f32).round() as usize * 4;
    let down = (eased * height as f32).round() as usize * row;
    match kind {
        Transition::Fade => blend(p, old, new, out),
        Transition::Black if p < 0.5 => dim(1.0 - 2.0 * p, old, out),
        Transition::Black => dim(2.0 * p - 1.0, new, out),
        Transition::SlideLeft => each_row(row, old, new, out, |out, old, new| {
            out[..row - across].copy_from_slice(&old[across..]);
            out[row - across..].copy_from_slice(&new[..across]);
        }),
        Transition::SlideRight => each_row(row, old, new, out, |out, old, new| {
            out[..across].copy_from_slice(&new[row - across..]);
            out[across..].copy_from_slice(&old[..row - across]);
        }),
        Transition::SlideUp => {
            let keep = out.len() - down;
            out[..keep].copy_from_slice(&old[down..]);
            out[keep..].copy_from_slice(&new[..down]);
        }
        Transition::SlideDown => {
            let keep = out.len() - down;
            out[..down].copy_from_slice(&new[keep..]);
            out[down..].copy_from_slice(&old[..keep]);
        }
        Transition::WipeLeft => each_row(row, old, new, out, |out, old, new| {
            out[..row - across].copy_from_slice(&old[..row - across]);
            out[row - across..].copy_from_slice(&new[row - across..]);
        }),
        Transition::WipeRight => each_row(row, old, new, out, |out, old, new| {
            out[..across].copy_from_slice(&new[..across]);
            out[across..].copy_from_slice(&old[across..]);
        }),
    }
}

fn each_row(
    row: usize,
    old: &[u8],
    new: &[u8],
    out: &mut [u8],
    draw: impl Fn(&mut [u8], &[u8], &[u8]),
) {
    let inputs = old.chunks_exact(row).zip(new.chunks_exact(row));
    for (out, (old, new)) in out.chunks_exact_mut(row).zip(inputs) {
        draw(out, old, new);
    }
}

fn blend(p: f32, old: &[u8], new: &[u8], out: &mut [u8]) {
    let b = (p * 256.0).round() as u32;
    let a = 256 - b;
    for ((out, old), new) in out.iter_mut().zip(old).zip(new) {
        *out = ((u32::from(*old) * a + u32::from(*new) * b + 128) >> 8) as u8;
    }
}

fn dim(level: f32, from: &[u8], out: &mut [u8]) {
    let level = (level * 256.0).round() as u32;
    for (out, from) in out
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(from.as_chunks::<4>().0)
    {
        for i in 0..3 {
            out[i] = ((u32::from(from[i]) * level) >> 8) as u8;
        }
        out[3] = 255;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Transition; 8] = [
        Transition::Fade,
        Transition::Black,
        Transition::SlideLeft,
        Transition::SlideRight,
        Transition::SlideUp,
        Transition::SlideDown,
        Transition::WipeLeft,
        Transition::WipeRight,
    ];

    #[test]
    fn every_transition_goes_from_old_to_new() {
        let old: Vec<u8> = (0..32).map(|i| if i % 4 == 3 { 255 } else { i }).collect();
        let new: Vec<u8> = old
            .iter()
            .map(|&v| if v == 255 { 255 } else { 200 - v })
            .collect();
        for kind in ALL {
            let mut out = vec![0; 32];
            mix(kind, 0.0, 4, &old, &new, &mut out);
            assert_eq!(out, old, "{kind:?} at 0");
            mix(kind, 1.0, 4, &old, &new, &mut out);
            assert_eq!(out, new, "{kind:?} at 1");
        }
    }

    #[test]
    fn halfway_looks_halfway() {
        let (old, new) = ([0, 0, 0, 255].repeat(4), [200, 200, 200, 255].repeat(4));
        let mut out = vec![0; 16];
        mix(Transition::Fade, 0.5, 4, &old, &new, &mut out);
        assert_eq!(out[..4], [100, 100, 100, 255]);
        mix(Transition::WipeRight, 0.5, 4, &old, &new, &mut out);
        assert_eq!((out[0], out[12]), (200, 0));
        mix(Transition::Black, 0.5, 4, &new, &new, &mut out);
        assert_eq!(out[..4], [0, 0, 0, 255]);
    }
}
