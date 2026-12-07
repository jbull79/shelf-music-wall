//! Drawing a series over time (web settings/series.ts): gaps stay gaps, x is time, the scales
//! carry round numbers, and a drift is named only when it beats the noise.

/// A reading: when (ms since the epoch), and its value (None: no reading).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub at_ms: f64,
    pub value: Option<f64>,
}

/// The window a chart covers.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Extent {
    pub min_ms: f64,
    pub max_ms: f64,
    pub min: f64,
    pub max: f64,
}

/// Which way a drift goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Up,
    Down,
    Flat,
}

/// A break in the record rather than a slow sample.
pub const GAP_MS: f64 = 5.0 * 60_000.0;

/// The window: the values present, a nearly flat series widened to `min_span` (so a fifth of a
/// degree does not read as chaos), from `floor` when given; None with nothing to draw.
pub fn extent(points: &[Point], min_span: f64, floor: Option<f64>) -> Option<Extent> {
    let values: Vec<f64> = points.iter().filter_map(|p| p.value).collect();
    if values.is_empty() {
        return None;
    }
    let mut min = values.iter().cloned().fold(f64::INFINITY, f64::min);
    let mut max = values.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    if let Some(f) = floor {
        min = min.min(f);
    }
    if max - min < min_span {
        let mid = (max + min) / 2.0;
        min = mid - min_span / 2.0;
        max = mid + min_span / 2.0;
    }
    if max == min {
        max = min + 1.0;
    }
    let times = points.iter().map(|p| p.at_ms);
    Some(Extent {
        min_ms: times.clone().fold(f64::INFINITY, f64::min),
        max_ms: times.fold(f64::NEG_INFINITY, f64::max),
        min: floor.map_or(min, |f| min.max(f)),
        max,
    })
}

/// The series as runs of points in a `w`×`h` box, one per unbroken run: a missing reading or a
/// gap over 5 min breaks it (the record of an outage is not bridged).
pub fn segments(points: &[Point], e: &Extent, w: f32, h: f32) -> Vec<Vec<[f32; 2]>> {
    let span_y = (e.max - e.min).max(1e-9);
    let y = |v: f64| h - ((v - e.min) / span_y) as f32 * h;
    let mut out = Vec::new();
    let mut run: Vec<[f32; 2]> = Vec::new();
    let mut last: Option<f64> = None;
    for p in points {
        let Some(v) = p.value else {
            if !run.is_empty() {
                out.push(std::mem::take(&mut run));
            }
            last = None;
            continue;
        };
        if last.is_some_and(|l| p.at_ms - l > GAP_MS) && !run.is_empty() {
            out.push(std::mem::take(&mut run));
        }
        run.push([x_for(p.at_ms, e, w), y(v)]);
        last = Some(p.at_ms);
    }
    if !run.is_empty() {
        out.push(run);
    }
    out
}

/// Where a moment sits across a `w`-wide chart.
pub fn x_for(at_ms: f64, e: &Extent, w: f32) -> f32 {
    ((at_ms - e.min_ms) / (e.max_ms - e.min_ms).max(1.0)) as f32 * w
}

/// A drift in words (describeTrend): "steady" under the noise floor.
pub fn describe_trend(per_hour: Option<f64>, unit: &str, noise_floor: f64) -> (Direction, String) {
    let Some(r) = per_hour else { return (Direction::Flat, "not enough history yet".into()) };
    if r.abs() < noise_floor {
        return (Direction::Flat, "steady".into());
    }
    let a = r.abs();
    // Number(toFixed(1)): no trailing zero
    let n = if a >= 10.0 { format!("{}", a.round()) } else { format!("{}", (a * 10.0).round() / 10.0) };
    if r > 0.0 {
        (Direction::Up, format!("rising {n}{unit}/hour"))
    } else {
        (Direction::Down, format!("falling {n}{unit}/hour"))
    }
}

/// A value scale on round numbers (niceTicks): about `count` steps of 1, 2 or 5 ×10ⁿ, the range
/// widened to whole steps.
pub fn nice_ticks(min: f64, max: f64, count: usize) -> (f64, f64, Vec<f64>) {
    let max = if max <= min { min + 1.0 } else { max };
    let rough = (max - min) / count.max(1) as f64;
    let mag = 10f64.powf(rough.log10().floor());
    let step = [1.0, 2.0, 5.0, 10.0].into_iter().find(|m| m * mag >= rough).unwrap_or(10.0) * mag;
    let lo = (min / step).floor() * step;
    let hi = (max / step).ceil() * step;
    let mut ticks = Vec::new();
    let mut v = lo;
    while v <= hi + step / 2.0 {
        ticks.push((v * 1e10).round() / 1e10);
        v += step;
    }
    (ticks[0], *ticks.last().unwrap(), ticks)
}

const TIME_STEPS_MIN: [f64; 11] = [5.0, 10.0, 15.0, 30.0, 60.0, 120.0, 180.0, 360.0, 720.0, 1440.0, 2880.0];

/// The time axis's marks on whole local minutes, hours or days; `offset_min` is
/// getTimezoneOffset (minutes behind UTC).
pub fn time_ticks(min_ms: f64, max_ms: f64, count: usize, offset_min: f64) -> Vec<f64> {
    let span = (max_ms - min_ms).max(1.0);
    let step = TIME_STEPS_MIN.iter().map(|m| m * 60_000.0).find(|s| span / s <= count as f64 + 1.0).unwrap_or(2880.0 * 60_000.0);
    let shift = -offset_min * 60_000.0;
    let mut out = Vec::new();
    let mut t = ((min_ms + shift) / step).ceil() * step - shift;
    while t <= max_ms {
        out.push(t);
        t += step;
    }
    out
}

/// Lowest, average and highest, gaps ignored.
pub fn stats(points: &[Point]) -> Option<(f64, f64, f64)> {
    let v: Vec<f64> = points.iter().filter_map(|p| p.value).collect();
    if v.is_empty() {
        return None;
    }
    Some((v.iter().cloned().fold(f64::INFINITY, f64::min), v.iter().sum::<f64>() / v.len() as f64, v.iter().cloned().fold(f64::NEG_INFINITY, f64::max)))
}

/// The reading closest to a moment, within `max_gap_ms` (none inside an outage).
pub fn nearest(points: &[Point], at_ms: f64, max_gap_ms: f64) -> Option<Point> {
    let mut best: Option<Point> = None;
    for p in points.iter().filter(|p| p.value.is_some()) {
        if best.is_none_or(|b| (p.at_ms - at_ms).abs() < (b.at_ms - at_ms).abs()) {
            best = Some(*p);
        }
    }
    best.filter(|b| (b.at_ms - at_ms).abs() <= max_gap_ms)
}

/// The least-squares slope per hour (TrendChart's trendOf): at least six readings over 15 min.
pub fn drift(points: &[Point]) -> Option<f64> {
    let u: Vec<(f64, f64)> = points.iter().filter_map(|p| p.value.map(|v| (p.at_ms, v))).collect();
    if u.len() < 6 || u[u.len() - 1].0 - u[0].0 < 15.0 * 60_000.0 {
        return None;
    }
    let n = u.len() as f64;
    let mx = u.iter().map(|p| p.0).sum::<f64>() / n;
    let my = u.iter().map(|p| p.1).sum::<f64>() / n;
    let (mut num, mut den) = (0.0, 0.0);
    for (x, y) in &u {
        num += (x - mx) * (y - my);
        den += (x - mx).powi(2);
    }
    (den != 0.0).then(|| num / den * 3_600_000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minutes: f64, value: Option<f64>) -> Point {
        Point { at_ms: minutes * 60_000.0, value }
    }

    // series.test.ts, every case
    #[test]
    fn the_window_covers_the_values_and_widens_a_flat_series() {
        let e = extent(&[at(0.0, Some(40.0)), at(10.0, Some(60.0))], 0.0, None).unwrap();
        assert_eq!((e.min, e.max), (40.0, 60.0));
        let e = extent(&[at(0.0, Some(50.0)), at(10.0, Some(50.2))], 10.0, None).unwrap();
        assert!((e.max - e.min - 10.0).abs() < 1e-5 && e.min < 50.0 && e.max > 50.2);
        assert_eq!(extent(&[at(0.0, None), at(5.0, None)], 0.0, None), None);
        assert_eq!(extent(&[], 0.0, None), None);
        assert_eq!(extent(&[at(0.0, Some(30.0)), at(10.0, Some(40.0))], 0.0, Some(0.0)).unwrap().min, 0.0, "a rate from zero");
        let e = extent(&[at(0.0, Some(5.0)), at(10.0, Some(6.0)), at(0.0, Some(90.0)), at(20.0, Some(1.0))], 0.0, None).unwrap();
        assert_eq!((e.min, e.max, e.min_ms, e.max_ms), (1.0, 90.0, 0.0, 20.0 * 60_000.0));
    }

    #[test]
    fn the_path_puts_time_on_x_and_keeps_gaps() {
        let e = Extent { min_ms: 0.0, max_ms: 600_000.0, min: 0.0, max: 100.0 };
        assert_eq!(segments(&[at(0.0, Some(0.0)), at(2.0, Some(50.0)), at(4.0, Some(100.0))], &e, 300.0, 50.0), vec![vec![[0.0, 50.0], [60.0, 25.0], [120.0, 0.0]]]);
        assert_eq!(segments(&[at(0.0, Some(10.0)), at(1.0, Some(20.0)), at(30.0, Some(40.0)), at(31.0, Some(50.0))], &e, 100.0, 50.0).len(), 2, "a gap breaks it");
        assert_eq!(segments(&[at(0.0, Some(10.0)), at(1.0, None), at(2.0, Some(30.0))], &e, 100.0, 50.0).len(), 2, "so does a missing reading");
        assert_eq!(segments(&[at(0.0, Some(10.0))], &e, 100.0, 50.0).len(), 1, "a lone reading stays");
        assert!(segments(&[], &e, 100.0, 50.0).is_empty());
        assert!((x_for(300_000.0, &Extent { min_ms: 0.0, max_ms: 600_000.0, min: 0.0, max: 1.0 }, 200.0) - 100.0).abs() < 1e-5);
    }

    #[test]
    fn a_drift_is_named_only_past_the_noise() {
        assert_eq!(describe_trend(Some(2.5), "°C", 0.5), (Direction::Up, "rising 2.5°C/hour".into()));
        assert_eq!(describe_trend(Some(-40.0), "MiB", 5.0).0, Direction::Down);
        assert_eq!(describe_trend(Some(-40.0), " MiB", 5.0).1, "falling 40 MiB/hour");
        assert_eq!(describe_trend(Some(0.2), "°C", 0.5), (Direction::Flat, "steady".into()));
        assert_eq!(describe_trend(Some(-0.3), "°C", 0.5).0, Direction::Flat);
        assert_eq!(describe_trend(None, "°C", 0.5).1, "not enough history yet");
    }

    #[test]
    fn the_scales_are_round_and_local() {
        let (lo, hi, t) = nice_ticks(41.3, 63.8, 4);
        assert_eq!((lo, hi, t), (40.0, 70.0, vec![40.0, 50.0, 60.0, 70.0]));
        assert_eq!(nice_ticks(0.0, 0.23, 4).2, vec![0.0, 0.1, 0.2, 0.3]);
        let (lo, hi, _) = nice_ticks(5.0, 5.0, 4);
        assert!(hi > lo);
        let ticks = time_ticks(0.0, 6.0 * 3_600_000.0, 4, 0.0);
        assert!((3..=7).contains(&ticks.len()), "{ticks:?}");
        assert!(ticks.iter().all(|t| t % 3_600_000.0 == 0.0));
        let ticks = time_ticks(0.0, 6.0 * 3_600_000.0, 4, -60.0);
        assert!(ticks.iter().all(|t| (t + 60.0 * 60_000.0) % 3_600_000.0 == 0.0), "local hours: {ticks:?}");
    }

    #[test]
    fn stats_and_the_reading_under_a_finger() {
        assert_eq!(stats(&[at(0.0, Some(40.0)), at(1.0, None), at(2.0, Some(60.0)), at(3.0, Some(50.0))]), Some((40.0, 50.0, 60.0)));
        assert_eq!(stats(&[at(0.0, None)]), None);
        let pts = [at(0.0, Some(1.0)), at(1.0, Some(2.0)), at(2.0, None), at(10.0, Some(3.0))];
        assert_eq!(nearest(&pts, 1.4 * 60_000.0, GAP_MS).unwrap().value, Some(2.0));
        assert_eq!(nearest(&pts, 6.0 * 60_000.0, 2.0 * 60_000.0), None, "inside an outage: nothing");
    }

    #[test]
    fn a_drift_needs_six_readings_over_fifteen_minutes() {
        let rising: Vec<Point> = (0..6).map(|i| at(i as f64 * 3.0, Some(40.0 + i as f64))).collect();
        assert!((drift(&rising).unwrap() - 20.0).abs() < 1e-6, "a degree every 3 min is 20 an hour");
        assert_eq!(drift(&rising[..5]), None, "five readings");
        let quick: Vec<Point> = (0..6).map(|i| at(i as f64, Some(40.0))).collect();
        assert_eq!(drift(&quick), None, "five minutes");
    }
}
