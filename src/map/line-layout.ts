/**
 * Where the dashes and symbols of a line go.
 *
 * SVG's `stroke-dasharray` starts a pattern at the line's first point and
 * lets it run: it cannot put a dash round a corner, end a line with a whole
 * dash or centre a dash on a point the mapper chose. Map programs do all
 * three, so here the dashes are worked out one by one, and drawn as pieces of
 * the line. Shared by the OCAD and the OpenOrienteering Mapper renderer; all
 * lengths are in the map's own units, and nothing depends on which way y runs.
 */

/** A point of a path. After a `curve` point come two Bezier control points and the curve's end. */
export interface PathPoint {
  x: number;
  y: number;
  curve?: boolean;
}

/**
 * A point the pattern must fit: at a `corner` the pattern ends and starts
 * anew, so two whole dashes meet there; at a `dash` point one dash is centred.
 */
export type Mark = "corner" | "dash";

interface Segment {
  /** Start, (control, control,) end. */
  pts: { x: number; y: number }[];
  from: number;
  length: number;
  /** The length walked at each of the equal steps in t; curves only. */
  table?: number[];
}

/** A measured line: its pieces, and where its marked points lie along it. */
export interface Track {
  segments: Segment[];
  length: number;
  /** Ends where it starts. */
  closed: boolean;
  /** The marked points between the ends, as distances from the start, in order. */
  marks: { at: number; mark: Mark }[];
  /** The marks on the first and the last point. */
  startMark?: Mark | undefined;
  endMark?: Mark | undefined;
  /**
   * How far from the start each of the measured points lies, by its index. A curve's
   * control points have the distance of the point the curve starts at.
   */
  pointAt: number[];
}

/** A place on a line: the point, and the line's direction there (radians, in the map's axes). */
export interface Place {
  x: number;
  y: number;
  angle: number;
}

const CURVE_STEPS = 16;

type Xy = { x: number; y: number };

const mix = (a: Xy, b: Xy, t: number): Xy => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

const apart = (a: Xy, b: Xy) => Math.hypot(b.x - a.x, b.y - a.y);

/** A cubic Bezier cut in two at `t`, as its left and right halves' points. */
function split(p: Xy[], t: number): [Xy[], Xy[]] {
  const [a, b, c, d] = p as [Xy, Xy, Xy, Xy];
  const ab = mix(a, b, t);
  const bc = mix(b, c, t);
  const cd = mix(c, d, t);
  const abc = mix(ab, bc, t);
  const bcd = mix(bc, cd, t);
  const mid = mix(abc, bcd, t);
  return [
    [a, ab, abc, mid],
    [mid, bcd, cd, d],
  ];
}

/**
 * Measures one sub-path.
 *
 * @param points - The path's points, see `PathPoint`.
 * @param marks - The mark of each point, by index, where it has one.
 * @param closed - Whether the line ends where it starts.
 */
export function measure(
  points: PathPoint[],
  marks: (Mark | undefined)[],
  closed: boolean,
): Track {
  const track: Track = {
    segments: [],
    length: 0,
    closed,
    marks: [],
    startMark: marks[0],
    endMark: marks[points.length - 1],
    pointAt: points.map(() => 0),
  };
  let i = 0;
  while (i < points.length - 1) {
    const curve = points[i]!.curve === true && i + 3 < points.length;
    const step = curve ? 3 : 1;
    const pts = points.slice(i, i + step + 1);
    let length = 0;
    let table: number[] | undefined;
    if (curve) {
      table = [0];
      let before: Xy = pts[0]!;
      for (let k = 1; k <= CURVE_STEPS; k++) {
        const at = split(pts, k / CURVE_STEPS)[0][3]!;
        length += apart(before, at);
        table.push(length);
        before = at;
      }
    } else length = apart(pts[0]!, pts[1]!);
    if (length > 0) {
      track.segments.push({
        pts,
        from: track.length,
        length,
        ...(table ? { table } : {}),
      });
      track.length += length;
    }
    for (let k = i + 1; k < i + step; k++) track.pointAt[k] = track.pointAt[i]!;
    i += step;
    track.pointAt[i] = track.length;
    const mark = marks[i];
    if (mark && i < points.length - 1 && track.length > 0)
      track.marks.push({ at: track.length, mark });
  }
  return track;
}

/** The segment `s` lies on. */
function segmentAt(track: Track, s: number): Segment {
  let low = 0;
  let high = track.segments.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    const seg = track.segments[mid]!;
    if (s <= seg.from + seg.length) high = mid;
    else low = mid + 1;
  }
  return track.segments[low]!;
}

/** How far along a segment's own parameter (0–1) the distance `s` from the line's start is. */
function parameter(seg: Segment, s: number): number {
  const local = Math.min(seg.length, Math.max(0, s - seg.from));
  if (!seg.table) return local / seg.length;
  let k = 1;
  while (k < CURVE_STEPS && seg.table[k]! < local) k++;
  const before = seg.table[k - 1]!;
  const step = seg.table[k]! - before;
  return (k - 1 + (step > 0 ? (local - before) / step : 0)) / CURVE_STEPS;
}

/** The point at distance `s` from the start, and the line's direction there. */
export function placeAt(track: Track, s: number): Place {
  const seg = segmentAt(track, s);
  const t = parameter(seg, s);
  if (!seg.table) {
    const [a, b] = seg.pts as [Xy, Xy];
    return { ...mix(a, b, t), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }
  const [left, right] = split(seg.pts, t);
  const at = left[3]!;
  // The tangent runs between the neighbouring control points; where those
  // coincide with the point itself, the next one out gives the direction.
  const back = [left[2]!, left[1]!, left[0]!].find((p) => apart(p, at) > 1e-6);
  const ahead = [right[1]!, right[2]!, right[3]!].find(
    (p) => apart(p, at) > 1e-6,
  );
  const a = t < 1 && ahead ? at : (back ?? at);
  const b = t < 1 && ahead ? ahead : at;
  return { ...at, angle: Math.atan2(b.y - a.y, b.x - a.x) };
}

/** The piece of the line between two distances from its start. */
export function slice(track: Track, from: number, to: number): PathPoint[] {
  const out: PathPoint[] = [];
  for (const seg of track.segments) {
    const end = seg.from + seg.length;
    if (end <= from && seg !== track.segments[track.segments.length - 1])
      continue;
    if (seg.from >= to) break;
    const t0 = parameter(seg, from);
    const t1 = parameter(seg, to);
    if (!(t1 > t0)) continue;
    let pts: Xy[];
    if (seg.table) {
      pts = t1 < 1 ? split(seg.pts, t1)[0] : seg.pts;
      if (t0 > 0) pts = split(pts, t0 / t1)[1];
    } else {
      const [a, b] = seg.pts as [Xy, Xy];
      pts = [mix(a, b, t0), mix(a, b, t1)];
    }
    // Each piece starts where the one before ended: that point is already there.
    out.pop();
    pts.forEach((p, k) =>
      out.push(
        seg.table && k === 0
          ? { x: p.x, y: p.y, curve: true }
          : { x: p.x, y: p.y },
      ),
    );
  }
  return out;
}

/* -------------------------------------------------------------------- */
/* Dashes                                                                */
/* -------------------------------------------------------------------- */

/**
 * One unit of a dash pattern: dashes with gaps between them, so one gap fewer
 * than dashes. A plain dashed line's unit is a single dash.
 */
export interface DashUnit {
  dashes: number[];
  gaps: number[];
}

/** A dash pattern, see `layDashes`. */
export interface DashPattern {
  unit: DashUnit;
  /** Between the units. */
  gap: number;
  /**
   * The unit at the line's ends and on both sides of a corner, when it is not `unit`.
   * A single dash of length 0 makes the line start and end with a gap.
   */
  end?: DashUnit;
  /** The units at the line's own first and last end, when they are not `end`. */
  lineStart?: DashUnit;
  lineEnd?: DashUnit;
  /** Centre a dash where a closed line's ends meet, as at a dash point. */
  centreClosure?: boolean;
  /**
   * OCAD's rule for short lines, so that a short dashed line does not pass for
   * a solid one: a part between two marks has a gap as long as its dashes are
   * at least half their length, and when the line has fewer gaps than this, its
   * longest parts get one however short the dashes become. A line shorter than
   * `from` is left whole all the same. Absent: a part is
   * drawn whole when that is the closer fit.
   */
  minGaps?: { count: number; from: number };
}

/** Where a line's dashes are, and the places its symbols can stand. */
export interface DashLayout {
  /** The dashes, as distances from the line's start. A closed line's last and first
   * dash can meet: then the last one ends beyond the line's length. */
  runs: [number, number][];
  /** The middle of each dash, each unit and each gap between units. */
  dashCentres: number[];
  unitCentres: number[];
  gapCentres: number[];
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

/**
 * Parts this close to the longest one in length get a gap along with it, see
 * `DashPattern.minGaps`. Measured on maps exported from OCAD.
 */
const ALIKE = 0.86;

/** No line has this many dashes: a pattern that would is nonsense in the file. */
const MAX_UNITS = 20000;

/**
 * Lays a dash pattern along the line from `from` to `to`.
 *
 * The line is split at its marks. In each part the number of units is the one
 * that fits best, and the dashes are then made a little longer or shorter so
 * that the pattern comes out even; the gaps keep their size. A part too short
 * for a gap is drawn whole.
 */
export function layDashes(
  track: Track,
  pattern: DashPattern,
  from = 0,
  to = track.length,
): DashLayout {
  const out: DashLayout = {
    runs: [],
    dashCentres: [],
    unitCentres: [],
    gapCentres: [],
  };
  const { unit, gap } = pattern;
  const end = pattern.end ?? unit;
  // A unit of several dashes has no dash in its middle to centre on the point,
  // so there a dash point works as a corner.
  const canCentre = unit.dashes.length === 1;
  const half: DashUnit = { dashes: [unit.dashes[0]! / 2], gaps: [] };
  const whole = from <= 0 && to >= track.length;

  const closure: Mark | "end" =
    track.closed && whole
      ? (track.startMark ??
        track.endMark ??
        (pattern.centreClosure ? "dash" : "end"))
      : "end";
  // With OCAD's rules a dash point counts on the end of an open line too: the
  // line starts or stops in the middle of a dash.
  const ownEnd = (mark: Mark | undefined, here: boolean) =>
    !track.closed && here && mark === "dash" && pattern.minGaps !== undefined
      ? mark
      : closure;
  const stops: { at: number; mark: Mark | "end" }[] = [
    { at: from, mark: ownEnd(track.startMark, from <= 0) },
    ...track.marks.filter((m) => m.at > from && m.at < to),
    { at: to, mark: ownEnd(track.endMark, to >= track.length) },
  ];

  const addRun = (a: number, b: number) => {
    const last = out.runs[out.runs.length - 1];
    if (last && a - last[1] < 1e-6) last[1] = b;
    else out.runs.push([a, b]);
  };

  const parts = stops.slice(1).flatMap((stop, k) => {
    const start = stops[k]!;
    const length = stop.at - start.at;
    if (!(length > 0)) return [];
    const startHalf = canCentre && start.mark === "dash";
    const stopHalf = canCentre && stop.mark === "dash";
    const first = startHalf
      ? half
      : start.mark === "end" && k === 0
        ? (pattern.lineStart ?? end)
        : end;
    const last = stopHalf
      ? half
      : stop.mark === "end"
        ? (pattern.lineEnd ?? end)
        : end;
    const fit = (least: number) =>
      fitUnits(length, first, last, unit, gap, least);
    const dashes = sum(first.dashes) + sum(last.dashes);
    return [{ start, length, startHalf, stopHalf, dashes, fit, units: fit(1) }];
  });
  // Ends without a dash give every part its gaps already. The shortest lines have only
  // as many of the two as the symbol asks for: none, the one at the start, or both.
  const gapEnds = sum(end.dashes) <= 0;
  if (gapEnds && pattern.minGaps && track.length < pattern.minGaps.from) {
    const { count } = pattern.minGaps;
    for (const part of parts)
      if (count <= 0) part.units = [{ dashes: [part.length], gaps: [] }];
      else if (count === 1 && part.length > gap)
        part.units = [end, { dashes: [part.length - gap], gaps: [] }];
  }
  // A unit of several dashes: a line with one part has its two ends with a gap
  // between, however short they get, and nothing at all when the gap does not fit.
  if (pattern.minGaps && pattern.minGaps.count >= 1 && !canCentre && gap > 0 && parts.length === 1) {
    const part = parts[0]!;
    if (part.units.length === 1) part.units = part.length > gap ? part.fit(2) : [];
  }
  // Units of several dashes have gaps of their own, also when one stands alone.
  if (pattern.minGaps !== undefined && canCentre && gap > 0 && !gapEnds) {
    for (const part of parts)
      if (part.units.length === 1 && part.length - gap >= part.dashes / 2)
        part.units = part.fit(2);
    const wanted = track.length >= pattern.minGaps.from ? pattern.minGaps.count : 0;
    const count = () =>
      parts.reduce((n, part) => n + part.units.length - 1, 0);
    if (parts.length === 1 && count() < wanted)
      parts[0]!.units = parts[0]!.fit(wanted + 1);
    while (count() < wanted) {
      const solid = parts.filter((p) => p.units.length === 1 && p.length > gap);
      if (!solid.length) break;
      const longest = Math.max(...solid.map((p) => p.length));
      for (const part of solid)
        if (part.length >= ALIKE * longest) part.units = part.fit(2);
    }
  }

  for (const { start, startHalf, stopHalf, units } of parts) {
    if (startHalf) {
      // The dash that the part before ended with: counted once, here.
      out.dashCentres.push(start.at);
      out.unitCentres.push(start.at);
    }
    let at = start.at;
    units.forEach((u, k) => {
      if (k > 0) {
        out.gapCentres.push(at + gap / 2);
        at += gap;
      }
      const isHalf =
        (k === 0 && startHalf) || (k === units.length - 1 && stopHalf);
      const unitStart = at;
      u.dashes.forEach((dash, n) => {
        if (n > 0) at += u.gaps[n - 1]!;
        if (dash > 0) addRun(at, at + dash);
        if (!isHalf) out.dashCentres.push(at + dash / 2);
        at += dash;
      });
      if (!isHalf) out.unitCentres.push((unitStart + at) / 2);
    });
  }

  // On a closed line the last dash runs on into the first one.
  const first = out.runs[0];
  const last = out.runs[out.runs.length - 1];
  if (
    track.closed &&
    whole &&
    first &&
    last &&
    first !== last &&
    first[0] <= 1e-6 &&
    last[1] >= track.length - 1e-6
  ) {
    last[1] = track.length + first[1];
    out.runs.shift();
  }
  return out;
}

/**
 * The units that fill `length`, stretched or shrunk to fit; a single solid one if it is too short.
 *
 * @param least - At least this many units, however short their dashes get, if there is room for the gaps.
 */
function fitUnits(
  length: number,
  first: DashUnit,
  last: DashUnit,
  unit: DashUnit,
  gap: number,
  least: number,
): DashUnit[] {
  const solid: DashUnit[] = [{ dashes: [length], gaps: [] }];
  const unitDashes = sum(unit.dashes);
  const unitGaps = sum(unit.gaps);
  const endDashes = sum(first.dashes) + sum(last.dashes);
  const endGaps = sum(first.gaps) + sum(last.gaps);
  const period = unitDashes + unitGaps + gap;
  if (!(period > 0)) return solid;

  // How much the dashes are stretched with `n` units between the two end ones.
  const stretch = (n: number) =>
    (length - endGaps - n * unitGaps - (n + 1) * gap) /
    (endDashes + n * unitDashes);
  const exact = (length - endDashes - endGaps - gap) / period;
  if (exact > MAX_UNITS) return solid;
  let n = 0;
  let best = Infinity;
  const fewest = Math.max(0, least - 2);
  for (const candidate of [
    Math.max(fewest, Math.floor(exact)),
    Math.max(fewest, Math.ceil(exact)),
  ]) {
    const s = stretch(candidate);
    const off = s > 0 ? Math.abs(Math.log(s)) : Infinity;
    if (off < best) {
      best = off;
      n = candidate;
    }
  }

  // Or just one unit: the longer of the two ends' on its own.
  const alone = sum(first.dashes) >= sum(last.dashes) ? first : last;
  // Ends without a dash, and no room for a dash between their gaps.
  if (!(sum(alone.dashes) > 0) && !(best < Infinity)) return [];
  const aloneStretch = (length - sum(alone.gaps)) / sum(alone.dashes);
  const aloneOff =
    aloneStretch > 0 ? Math.abs(Math.log(aloneStretch)) : Infinity;
  const scaled = (u: DashUnit, s: number): DashUnit => ({
    dashes: u.dashes.map((d) => d * s),
    gaps: u.gaps,
  });
  if (!(best < aloneOff) && !(least > 1 && best < Infinity)) {
    // A gap inside it is kept only while the dashes round it are still dashes.
    return aloneStretch >= 0.5 ? [scaled(alone, aloneStretch)] : solid;
  }
  const s = stretch(n);
  return [
    scaled(first, s),
    ...Array.from({ length: n }, () => scaled(unit, s)),
    scaled(last, s),
  ];
}

/** A line's dash as a path: `slice`, also for the dash that passes a closed line's start. */
export function runPath(track: Track, [from, to]: [number, number]): PathPoint[] {
  // Rounding can put an open line's last dash a hair past its end.
  if (!track.closed || to <= track.length + 1e-6)
    return slice(track, from, to);
  const head = slice(track, from, track.length);
  head.pop();
  return [...head, ...slice(track, 0, to - track.length)];
}

/* -------------------------------------------------------------------- */
/* Symbols along a solid line                                            */
/* -------------------------------------------------------------------- */

/**
 * Where symbols repeated along a solid line stand, as distances from its start.
 *
 * In each part between two marks: one at `end` from each end and the rest
 * evenly between, about `spacing` apart. All the lengths are stretched alike to
 * fit. With `end` 0 they stand on the ends and the marks themselves.
 *
 * @param spread - The length of a group of symbols standing together; the
 * places are the groups' middles, and `spacing` and `end` are counted from their edges.
 * @param roundUp - How much of a spacing must be left over for one more symbol.
 * @param always - Put one symbol in the middle of a part too short for the pattern.
 * @param ownEnds - OCAD's way with `end` 0: each part has its own symbols on both its
 * ends, so two stand on a mark, each turned as its own part runs; and a part too short
 * for two has one, on its first point. The second of two on a mark is given a hair
 * further on, so that `placeAt` finds the direction after the mark.
 * @param least - OCAD's way with an `end`: the least number of symbols counts for the
 * whole line, not for each part. A part too short for its two ends has none, and only when
 * the line then has too few do its longest parts get one. Replaces `always`.
 */
export function laySymbols(
  track: Track,
  spacing: number,
  end: number,
  spread: number,
  always: boolean,
  from = 0,
  to = track.length,
  roundUp = 0.5,
  ownEnds = false,
  least?: number,
): number[] {
  const out: number[] = [];
  const perLine = least !== undefined && end > 0 && spacing > 0;
  const empty: { start: number; length: number }[] = [];
  const own = ownEnds && end <= 0 && spread <= 0;
  const stops = [
    from,
    ...track.marks.map((m) => m.at).filter((m) => m > from && m < to),
    to,
  ];
  for (let i = 1; i < stops.length; i++) {
    const start = stops[i - 1]!;
    const length = stops[i]! - start;
    if (!(length > 0)) continue;
    const free = length - spread - 2 * end;
    if (perLine && free < 0) {
      empty.push({ start, length });
      continue;
    }
    if (!(spacing > 0) || free < 0) {
      // Too short for the ends: one symbol, if any.
      if (always || length > 2 * end - (spacing + spread) / 2)
        out.push(start + length / 2);
      continue;
    }
    let n = Math.floor(free / (spacing + spread) + 1 - roundUp);
    if (own && n < 1) {
      out.push(out[out.length - 1] === start ? start + AFTER_MARK : start);
      continue;
    }
    if (end <= 0) n = Math.max(1, n);
    n = Math.min(n, MAX_UNITS);
    const scale = (length - (n + 1) * spread) / (n * spacing + 2 * end);
    if (!(scale > 0)) {
      if (always) out.push(start + length / 2);
      continue;
    }
    const step = spacing * scale + spread;
    for (let k = 0; k <= n; k++) {
      const at = start + end * scale + spread / 2 + k * step;
      // With no end length, one part's last symbol is the next one's first.
      const last = out[out.length - 1];
      if (last !== undefined && at - last < 1e-6) {
        if (own) out.push(at + AFTER_MARK);
        continue;
      }
      if (track.closed && end <= 0 && spread <= 0 && at >= track.length - 1e-6)
        continue;
      out.push(at);
    }
  }
  if (!perLine || out.length >= least) return out;
  if (stops.length === 2) {
    // One part: as many as asked for, with the ends and the spacing shrunk alike.
    const scale = (to - from) / ((least - 1) * spacing + 2 * end);
    return Array.from({ length: least }, (_, k) => from + (end + k * spacing) * scale);
  }
  while (out.length < least && empty.length) {
    const longest = Math.max(...empty.map((p) => p.length));
    for (let i = empty.length - 1; i >= 0; i--) {
      const { start, length } = empty[i]!;
      if (length < ALIKE * longest) continue;
      out.push(start + length / 2);
      empty.splice(i, 1);
    }
  }
  return out.sort((a, b) => a - b);
}

/**
 * The places and sizes of symbols that get smaller and closer together along a line,
 * as OCAD lays them: the size falls evenly from symbol to symbol, the room between two
 * follows it, and the number is the one that needs the least stretching to fill the
 * line. The line's marked points are not counted with.
 *
 * @param from - Where the line starts to carry symbols, as a distance along it.
 * @param to - Where it stops.
 * @param spacing - Between two symbols of full size.
 * @param end - From `from` and `to` to the nearest symbol; it does not shrink.
 * @param both - Smallest at both ends and full size in the middle, instead of full
 * size at the start and smallest at the end.
 * @param last - The smallest size, as a share of the full one (0–1).
 */
export function layDecreasing(
  from: number,
  to: number,
  spacing: number,
  end: number,
  both: boolean,
  last: number,
): { at: number; scale: number }[] {
  const free = to - from - 2 * end;
  if (!(spacing > 0) || !(free > 0)) return [];
  // The size of symbol `i` of `n + 1`.
  const size = (i: number, n: number) =>
    1 - (1 - last) * (both ? Math.abs(i - n / 2) / (n / 2) : i / n);
  // The room after symbol `i` follows the two sizes around it.
  const rooms = (n: number) =>
    Array.from({ length: n }, (_, i) => (size(i, n) + size(i + 1, n)) / 2);
  const total = (n: number) => rooms(n).reduce((a, b) => a + b, 0) * spacing;
  let n = Math.max(1, Math.round(free / (spacing * ((1 + last) / 2))));
  for (const other of [n - 1, n + 1])
    if (other >= 1 && Math.abs(total(other) - free) < Math.abs(total(n) - free)) n = other;
  const stretch = free / total(n);
  const out = [{ at: from + end, scale: size(0, n) }];
  rooms(n).forEach((room, i) =>
    out.push({
      at: out[i]!.at + room * spacing * stretch,
      scale: size(i + 1, n),
    }),
  );
  return out;
}

/** How far past a mark the second of two symbols on it is put, see `laySymbols`. */
const AFTER_MARK = 1e-4;

/** The places of `count` symbols standing `distance` apart, centred on each of `centres`. */
export function grouped(
  centres: number[],
  count: number,
  distance: number,
  length: number,
): number[] {
  const n = Math.max(1, Math.floor(count));
  if (n === 1) return centres;
  return centres.flatMap((c) =>
    Array.from({ length: n }, (_, k) =>
      Math.min(length, Math.max(0, c + (k - (n - 1) / 2) * distance)),
    ),
  );
}

/* -------------------------------------------------------------------- */
/* Shapes                                                                */
/* -------------------------------------------------------------------- */

/** How far out a sharp corner's point may move when a line is shifted, in times the shift. */
const MAX_CORNER_SHIFT = 2;

/**
 * The same path moved `distance` to the side its normal (−dy, dx) points to.
 *
 * Each point moves along the corner's bisector, further the sharper the
 * corner, so that every straight piece keeps its distance. Control points are
 * moved as corners of the control polygon, which keeps a curve parallel to
 * within hundredths of the shift at the sizes a map has.
 */
export function shiftPath<P extends Xy>(
  points: P[],
  distance: number,
  closed: boolean,
): P[] {
  const last = points.length - 1;
  if (last < 1 || distance === 0) return points;
  const direction = (from: number, step: number): Xy | null => {
    // The next point that is not in the same place, round the ring if closed.
    for (let k = 1; k <= last; k++) {
      let j = from + step * k;
      if (j < 0 || j > last) {
        if (!closed) return null;
        j = (j + last) % last;
      }
      const len = apart(points[from]!, points[j]!);
      if (len > 0) {
        return {
          x: (step * (points[j]!.x - points[from]!.x)) / len,
          y: (step * (points[j]!.y - points[from]!.y)) / len,
        };
      }
    }
    return null;
  };
  return points.map((p, i) => {
    const before = direction(i, -1);
    const after = direction(i, 1);
    const a = before ?? after;
    const b = after ?? before;
    if (!a || !b) return p;
    const sx = a.x + b.x;
    const sy = a.y + b.y;
    const len = Math.hypot(sx, sy);
    // Straight back the way it came: there is no bisector.
    const ux = len > 1e-6 ? sx / len : a.x;
    const uy = len > 1e-6 ? sy / len : a.y;
    // len / 2 is the cosine of half the turn.
    const out = distance * Math.min(MAX_CORNER_SHIFT, 2 / Math.max(len, 1e-6));
    return { ...p, x: p.x - uy * out, y: p.y + ux * out };
  });
}

/**
 * A pointed line end: the outline of the piece from `from` to `to`, as wide as
 * the line at its inner end and coming to a point at the outer one.
 *
 * @param outer - Which end is the point.
 */
export function pointedEnd(
  track: Track,
  from: number,
  to: number,
  width: number,
  outer: "from" | "to",
): PathPoint[] {
  const length = to - from;
  if (!(length > 0) || !(width > 0)) return [];
  const steps = 12;
  const left: PathPoint[] = [];
  const right: PathPoint[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const at = placeAt(track, from + length * t);
    const r = (width / 2) * (outer === "from" ? t : 1 - t);
    const dx = -Math.sin(at.angle) * r;
    const dy = Math.cos(at.angle) * r;
    left.push({ x: at.x + dx, y: at.y + dy });
    right.unshift({ x: at.x - dx, y: at.y - dy });
  }
  return [...left, ...right];
}

/** Two decimals: a hundred-thousandth of a millimetre or so, and far shorter files. */
const short = (n: number) => Math.round(n * 100) / 100 + 0;

/**
 * A path as SVG path data.
 *
 * @param ySign - −1 for a map whose y runs upwards, 1 when it already runs down.
 */
export function svgPath(
  points: PathPoint[],
  ySign: 1 | -1,
  closed = false,
): string {
  if (points.length < 2) return "";
  const at = (p: Xy) => `${short(p.x)} ${short(ySign * p.y)}`;
  const out = [`M ${at(points[0]!)}`];
  let i = 0;
  while (i < points.length - 1) {
    if (points[i]!.curve && i + 3 < points.length) {
      out.push(
        `C ${at(points[i + 1]!)} ${at(points[i + 2]!)} ${at(points[i + 3]!)}`,
      );
      i += 3;
    } else {
      i += 1;
      out.push(`L ${at(points[i]!)}`);
    }
  }
  if (closed) out.push("Z");
  return out.join(" ");
}
