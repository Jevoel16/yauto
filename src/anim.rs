use serde::Deserialize;

#[derive(Debug, Clone, Copy, PartialEq, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Ease {
    Linear,
    In,
    Out,
    #[default]
    InOut,
    /// Overshoots the target a little, then settles.
    Back,
}

impl Ease {
    pub fn apply(self, p: f32) -> f32 {
        let p = p.clamp(0.0, 1.0);
        let rest = 1.0 - p;
        match self {
            Ease::Linear => p,
            Ease::In => p * p * p,
            Ease::Out => 1.0 - rest * rest * rest,
            Ease::InOut if p < 0.5 => 4.0 * p * p * p,
            Ease::InOut => 1.0 - 4.0 * rest * rest * rest,
            Ease::Back => 1.0 - 2.7 * rest * rest * rest + 1.7 * rest * rest,
        }
    }
}

/// How an item looks at one moment. Positions are canvas pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pose {
    pub at: [f32; 2],
    pub scale: [f32; 2],
    pub rotate: f32,
    pub opacity: f32,
}

/// Goes from wherever the item is to the values set here. Times are scene seconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Move {
    pub start: f64,
    pub end: f64,
    pub ease: Ease,
    pub at: Option<[f32; 2]>,
    pub scale: Option<[f32; 2]>,
    pub rotate: Option<f32>,
    pub opacity: Option<f32>,
}

pub fn pose_at(base: Pose, moves: &[Move], t: f64) -> Pose {
    let mut pose = base;
    for m in moves.iter().take_while(|m| t >= m.start) {
        let p = m.ease.apply(progress(m.start, m.end, t));
        let mix = |from: f32, to: f32| from + (to - from) * p;
        let mix2 = |from: [f32; 2], to: [f32; 2]| [mix(from[0], to[0]), mix(from[1], to[1])];
        pose = Pose {
            at: m.at.map_or(pose.at, |to| mix2(pose.at, to)),
            scale: m.scale.map_or(pose.scale, |to| mix2(pose.scale, to)),
            rotate: m.rotate.map_or(pose.rotate, |to| mix(pose.rotate, to)),
            opacity: m.opacity.map_or(pose.opacity, |to| mix(pose.opacity, to)),
        };
    }
    pose
}

pub fn progress(start: f64, end: f64, t: f64) -> f32 {
    if end <= start {
        return if t >= start { 1.0 } else { 0.0 };
    }
    ((t - start) / (end - start)).clamp(0.0, 1.0) as f32
}

/// 0 to 1 multiplier for an item that fades in after `start` and out before `end`.
pub fn fade(start: f64, end: f64, fade_in: f64, fade_out: f64, t: f64) -> f32 {
    let up = progress(start, start + fade_in, t);
    let down = progress(end - fade_out, end, t);
    up * if fade_out > 0.0 { 1.0 - down } else { 1.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: Pose = Pose {
        at: [0.0, 0.0],
        scale: [1.0, 1.0],
        rotate: 0.0,
        opacity: 1.0,
    };

    fn go(start: f64, end: f64, x: f32) -> Move {
        Move {
            start,
            end,
            ease: Ease::Linear,
            at: Some([x, 0.0]),
            scale: None,
            rotate: None,
            opacity: None,
        }
    }

    #[test]
    fn every_ease_starts_at_0_and_ends_at_1() {
        for ease in [Ease::Linear, Ease::In, Ease::Out, Ease::InOut, Ease::Back] {
            assert!(ease.apply(0.0).abs() < 1e-5, "{ease:?}");
            assert!((ease.apply(1.0) - 1.0).abs() < 1e-5, "{ease:?}");
        }
        assert!(Ease::Back.apply(0.7) > 1.0);
    }

    #[test]
    fn moves_continue_from_where_the_last_one_ended() {
        let moves = [go(0.0, 1.0, 100.0), go(2.0, 3.0, 50.0)];
        let x = |t| pose_at(BASE, &moves, t).at[0];
        assert_eq!(
            [x(0.0), x(0.5), x(1.5), x(2.5), x(9.0)],
            [0.0, 50.0, 100.0, 75.0, 50.0]
        );
    }

    #[test]
    fn fades_in_and_out() {
        let f = |t| fade(1.0, 5.0, 1.0, 2.0, t);
        assert_eq!(
            [f(1.0), f(1.5), f(3.0), f(4.0), f(5.0)],
            [0.0, 0.5, 1.0, 0.5, 0.0]
        );
        assert_eq!(fade(0.0, 1.0, 0.0, 0.0, 0.0), 1.0);
    }
}
