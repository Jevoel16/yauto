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
    /// How many times it plays between `start` and `end`.
    pub repeat: u32,
    /// Comes back to where it began each time.
    pub yoyo: bool,
    pub at: Option<Route>,
    pub scale: Option<[f32; 2]>,
    pub rotate: Option<f32>,
    pub opacity: Option<f32>,
}

/// The way a move changes the position.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    Straight([f32; 2]),
    /// A smooth curve through every point, at an even speed.
    Path(Vec<[f32; 2]>),
    /// Around a point. One turn is a full circle, clockwise.
    Orbit {
        around: [f32; 2],
        turns: f32,
    },
}

impl Route {
    fn position(&self, from: [f32; 2], p: f32) -> [f32; 2] {
        match self {
            Route::Straight(to) => mix2(from, *to, p),
            Route::Path(points) => along(from, points, p),
            Route::Orbit { around, turns } => {
                let (sin, cos) = (turns * p * std::f32::consts::TAU).sin_cos();
                let [x, y] = [from[0] - around[0], from[1] - around[1]];
                [around[0] + x * cos - y * sin, around[1] + x * sin + y * cos]
            }
        }
    }
}

fn mix(from: f32, to: f32, p: f32) -> f32 {
    from + (to - from) * p
}

fn mix2(from: [f32; 2], to: [f32; 2], p: f32) -> [f32; 2] {
    [mix(from[0], to[0], p), mix(from[1], to[1], p)]
}

fn distance(a: [f32; 2], b: [f32; 2]) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Direction of the curve at `here`, leaning towards the closer neighbour so
/// unevenly spaced points don't make it overshoot.
fn heading(before: [f32; 2], here: [f32; 2], after: [f32; 2]) -> [f32; 2] {
    let (back, ahead) = (distance(before, here), distance(here, after));
    [0, 1].map(|k| match (back > 0.0, ahead > 0.0) {
        (true, true) => {
            let (into, out) = ((here[k] - before[k]) / back, (after[k] - here[k]) / ahead);
            (into * ahead + out * back) / (back + ahead)
        }
        (true, false) => (here[k] - before[k]) / back,
        (false, true) => (after[k] - here[k]) / ahead,
        (false, false) => 0.0,
    })
}

/// Walks a smooth curve by distance, so close points don't slow it down.
fn along(from: [f32; 2], points: &[[f32; 2]], p: f32) -> [f32; 2] {
    const STEPS: usize = 16;
    let point = |i: isize| match i {
        ..=0 => from,
        i => points[(i as usize - 1).min(points.len() - 1)],
    };
    let mut line = vec![from];
    for i in 0..points.len() as isize {
        let [a, b, c, d] = [point(i - 1), point(i), point(i + 1), point(i + 2)];
        let length = distance(b, c);
        let (leave, arrive) = (heading(a, b, c), heading(b, c, d));
        for step in 1..=STEPS {
            let t = step as f32 / STEPS as f32;
            let rest = 1.0 - t;
            line.push([0, 1].map(|k| {
                b[k] * (1.0 + 2.0 * t) * rest * rest
                    + leave[k] * length * t * rest * rest
                    + c[k] * t * t * (3.0 - 2.0 * t)
                    - arrive[k] * length * t * t * rest
            }));
        }
    }
    let total: f32 = line.windows(2).map(|w| distance(w[0], w[1])).sum();
    let mut left = total * p.clamp(0.0, 1.0);
    for w in line.windows(2) {
        let length = distance(w[0], w[1]);
        if left <= length && length > 0.0 {
            return mix2(w[0], w[1], left / length);
        }
        left -= length;
    }
    point(points.len() as isize)
}

impl Move {
    /// 0 to 1 within the current repeat, eased.
    fn amount(&self, t: f64) -> f32 {
        let p = progress(self.start, self.end, t);
        if p >= 1.0 {
            return if self.yoyo { 0.0 } else { 1.0 };
        }
        let p = (p * self.repeat as f32).fract();
        self.ease.apply(if self.yoyo {
            1.0 - (2.0 * p - 1.0).abs()
        } else {
            p
        })
    }
}

pub fn pose_at(base: Pose, moves: &[Move], t: f64) -> Pose {
    let mut pose = base;
    for m in moves.iter().filter(|m| t >= m.start) {
        let p = m.amount(t);
        pose = Pose {
            at: m
                .at
                .as_ref()
                .map_or(pose.at, |route| route.position(pose.at, p)),
            scale: m.scale.map_or(pose.scale, |to| mix2(pose.scale, to, p)),
            rotate: m.rotate.map_or(pose.rotate, |to| mix(pose.rotate, to, p)),
            opacity: m
                .opacity
                .map_or(pose.opacity, |to| mix(pose.opacity, to, p)),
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
            repeat: 1,
            yoyo: false,
            at: Some(Route::Straight([x, 0.0])),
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
    fn different_properties_can_move_at_once() {
        let grow = Move {
            at: None,
            scale: Some([3.0, 3.0]),
            ..go(0.5, 1.5, 0.0)
        };
        let pose = pose_at(BASE, &[go(0.0, 2.0, 100.0), grow], 1.0);
        assert_eq!((pose.at, pose.scale), ([50.0, 0.0], [2.0, 2.0]));
    }

    #[test]
    fn repeats_start_over_and_yoyo_comes_back() {
        let twice = Move {
            repeat: 2,
            ..go(0.0, 2.0, 100.0)
        };
        let x = |m: &Move, t| pose_at(BASE, std::slice::from_ref(m), t).at[0];
        assert_eq!(
            [x(&twice, 0.5), x(&twice, 1.5), x(&twice, 2.0)],
            [50.0, 50.0, 100.0]
        );
        let back = Move {
            yoyo: true,
            ..twice
        };
        assert_eq!(
            [x(&back, 0.25), x(&back, 0.5), x(&back, 1.0), x(&back, 5.0)],
            [50.0, 100.0, 0.0, 0.0]
        );
    }

    #[test]
    fn orbits_keep_their_distance() {
        let route = Route::Orbit {
            around: [10.0, 10.0],
            turns: 1.0,
        };
        let quarter = route.position([20.0, 10.0], 0.25);
        assert!(distance(quarter, [10.0, 20.0]) < 1e-3, "{quarter:?}");
        assert!(distance(route.position([20.0, 10.0], 1.0), [20.0, 10.0]) < 1e-3);
    }

    #[test]
    fn paths_pass_through_their_points_at_an_even_speed() {
        let route = Route::Path(vec![[10.0, 0.0], [100.0, 0.0]]);
        for (p, x) in [(0.0, 0.0), (0.1, 10.0), (0.5, 50.0), (1.0, 100.0)] {
            let at = route.position([0.0, 0.0], p);
            assert!(distance(at, [x, 0.0]) < 0.5, "{p}: {at:?}");
        }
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
