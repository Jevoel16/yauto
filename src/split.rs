//! Cuts one recording of many lines into one piece per line.

use crate::audio::RATE;

/// A sentence the speech recogniser found: which line it belongs to and where its middle is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Heard {
    pub line: usize,
    pub at: f64,
}

/// Quiet stretches of at least 0.14 s, in seconds. The start and the end don't count.
pub fn pauses(samples: &[i16]) -> Vec<(f64, f64)> {
    let block = RATE as usize / 100;
    let loud: Vec<f64> = samples
        .chunks_exact(block)
        .map(|b| (b.iter().map(|s| f64::from(*s).powi(2)).sum::<f64>() / block as f64).sqrt())
        .collect();
    let quiet = loud.iter().copied().fold(0.0, f64::max) * 0.03;
    let mut found = Vec::new();
    let mut since = None;
    for (i, level) in loud.iter().enumerate() {
        match (*level < quiet, since) {
            (true, None) => since = Some(i),
            (false, Some(start)) => {
                if start > 0 && i - start >= 14 {
                    found.push((start as f64 / 100.0, i as f64 / 100.0));
                }
                since = None;
            }
            _ => {}
        }
    }
    found
}

/// Picks one pause between every two lines so that together they fit best: each line keeps a
/// steady pace for its `size`, pauses are long, and heard sentences stay inside their own line.
/// Returns the start and end of every line, or `None` when there are too few pauses.
pub fn cut(
    sizes: &[f64],
    pauses: &[(f64, f64)],
    heard: &[Heard],
    total: f64,
) -> Option<Vec<(f64, f64)>> {
    let lines = sizes.len();
    let edges: Vec<(f64, f64)> = [(0.0, 0.0)]
        .into_iter()
        .chain(pauses.iter().copied())
        .chain([(total, total)])
        .collect();
    let last = edges.len() - 1;
    let pace = sizes.iter().sum::<f64>() / total;
    // best[i][e]: lowest cost of the first i lines when line i ends at edge e, and the edge before.
    let mut best = vec![vec![(f64::INFINITY, 0); edges.len()]; lines + 1];
    best[0][0] = (0.0, 0);
    for line in 0..lines {
        for end in 1..edges.len() {
            if (line == lines - 1) != (end == last) {
                continue;
            }
            for start in 0..end {
                let before = best[line][start].0;
                let (from, to) = (edges[start].1, edges[end].0);
                if !before.is_finite() || to - from < 0.3 {
                    continue;
                }
                let off = ((to - from) * pace / sizes[line]).ln();
                let pause = if end == last {
                    0.0
                } else {
                    (edges[end].1 - edges[end].0).min(1.4)
                };
                let misplaced = heard.iter().filter(|h| {
                    let inside = h.at > from - 0.2 && h.at < to + 0.2;
                    let deep = h.at > from + 0.2 && h.at < to - 0.2;
                    if h.line == line { !inside } else { deep }
                });
                let cost = before + 5.0 * off * off - 1.6 * pause + 9.0 * misplaced.count() as f64;
                if cost < best[line + 1][end].0 {
                    best[line + 1][end] = (cost, start);
                }
            }
        }
    }
    if !best[lines][last].0.is_finite() {
        return None;
    }
    let mut pieces = vec![(0.0, 0.0); lines];
    let mut end = last;
    for line in (0..lines).rev() {
        let start = best[line + 1][end].1;
        pieces[line] = (edges[start].1, edges[end].0);
        end = start;
    }
    Some(pieces)
}

/// Lines whose piece can't be trusted: an odd pace, or a sentence of another line inside.
pub fn doubtful(sizes: &[f64], pieces: &[(f64, f64)], heard: &[Heard]) -> Vec<bool> {
    let mut paces: Vec<f64> = sizes
        .iter()
        .zip(pieces)
        .map(|(size, (a, b))| size / (b - a))
        .collect();
    let own = paces.clone();
    paces.sort_by(f64::total_cmp);
    let usual = paces[paces.len() / 2];
    (0..pieces.len())
        .map(|line| {
            let (from, to) = pieces[line];
            let strange = !(usual / 1.9..=usual * 1.9).contains(&own[line]);
            let crossed = heard.iter().any(|h| match h.line == line {
                true => h.at < from - 0.2 || h.at > to + 0.2,
                false => h.at > from + 0.2 && h.at < to - 0.2,
            });
            strange || crossed
        })
        .collect()
}

pub fn sentences(text: &str) -> Vec<String> {
    let mut found = vec![String::new()];
    for word in text.split_whitespace() {
        if let Some(sentence) = found.last_mut() {
            *sentence += word;
            *sentence += " ";
        }
        if word
            .trim_end_matches(['"', '\'', ')'])
            .ends_with(['.', '?', '!'])
        {
            found.push(String::new());
        }
    }
    let end = |c: char| c.is_whitespace() || matches!(c, '.' | '?' | '!');
    found
        .iter()
        .map(|s| s.trim_matches(end).to_owned())
        .filter(|s| !s.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_pauses_between_sounds() {
        let second = RATE as usize;
        let mut samples = vec![0i16; second * 3];
        for range in [0..second, second * 3 / 2..second * 3] {
            samples[range]
                .iter_mut()
                .enumerate()
                .for_each(|(i, s)| *s = if i % 60 < 30 { 9000 } else { -9000 });
        }
        assert_eq!(pauses(&samples), [(1.0, 1.5)]);
    }

    #[test]
    fn cuts_at_the_pauses_that_fit_the_line_lengths() {
        // The longest pause is inside the second line.
        let pauses = [(2.0, 2.5), (4.0, 4.9), (7.0, 7.5)];
        let pieces = cut(&[20.0, 45.0, 20.0], &pauses, &[], 9.5).unwrap();
        assert_eq!(pieces, [(0.0, 2.0), (2.5, 7.0), (7.5, 9.5)]);
        assert_eq!(doubtful(&[20.0, 45.0, 20.0], &pieces, &[]), [false; 3]);
        assert_eq!(cut(&[1.0, 1.0, 1.0], &[(1.0, 1.2)], &[], 3.0), None);
    }

    #[test]
    fn heard_sentences_overrule_the_pace() {
        let pauses = [(2.0, 2.4), (5.0, 5.4)];
        let heard = [Heard { line: 0, at: 3.5 }];
        assert_eq!(
            cut(&[10.0, 30.0], &pauses, &[], 8.0).unwrap()[0],
            (0.0, 2.0)
        );
        assert_eq!(
            cut(&[10.0, 30.0], &pauses, &heard, 8.0).unwrap()[0],
            (0.0, 5.0)
        );
        assert_eq!(
            doubtful(&[10.0, 30.0], &[(0.0, 2.0), (2.4, 8.0)], &heard),
            [true, true]
        );
    }

    #[test]
    fn sentences_end_at_punctuation() {
        assert_eq!(
            sentences("He waited. \"Empty.\" Really?! Yes, 3.5 times"),
            ["He waited", "\"Empty.\"", "Really", "Yes, 3.5 times"]
        );
    }
}
