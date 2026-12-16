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
    pts: {
        x: number;
        y: number;
    }[];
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
    marks: {
        at: number;
        mark: Mark;
    }[];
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
type Xy = {
    x: number;
    y: number;
};
/**
 * Measures one sub-path.
 *
 * @param points - The path's points, see `PathPoint`.
 * @param marks - The mark of each point, by index, where it has one.
 * @param closed - Whether the line ends where it starts.
 */
export declare function measure(points: PathPoint[], marks: (Mark | undefined)[], closed: boolean): Track;
/** The point at distance `s` from the start, and the line's direction there. */
export declare function placeAt(track: Track, s: number): Place;
/** The piece of the line between two distances from its start. */
export declare function slice(track: Track, from: number, to: number): PathPoint[];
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
    minGaps?: {
        count: number;
        from: number;
    };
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
/**
 * Lays a dash pattern along the line from `from` to `to`.
 *
 * The line is split at its marks. In each part the number of units is the one
 * that fits best, and the dashes are then made a little longer or shorter so
 * that the pattern comes out even; the gaps keep their size. A part too short
 * for a gap is drawn whole.
 */
export declare function layDashes(track: Track, pattern: DashPattern, from?: number, to?: number): DashLayout;
/** A line's dash as a path: `slice`, also for the dash that passes a closed line's start. */
export declare function runPath(track: Track, [from, to]: [number, number]): PathPoint[];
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
export declare function laySymbols(track: Track, spacing: number, end: number, spread: number, always: boolean, from?: number, to?: number, roundUp?: number, ownEnds?: boolean, least?: number): number[];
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
export declare function layDecreasing(from: number, to: number, spacing: number, end: number, both: boolean, last: number): {
    at: number;
    scale: number;
}[];
/** The places of `count` symbols standing `distance` apart, centred on each of `centres`. */
export declare function grouped(centres: number[], count: number, distance: number, length: number): number[];
/**
 * The same path moved `distance` to the side its normal (−dy, dx) points to.
 *
 * Each point moves along the corner's bisector, further the sharper the
 * corner, so that every straight piece keeps its distance. Control points are
 * moved as corners of the control polygon, which keeps a curve parallel to
 * within hundredths of the shift at the sizes a map has.
 */
export declare function shiftPath<P extends Xy>(points: P[], distance: number, closed: boolean): P[];
/**
 * A pointed line end: the outline of the piece from `from` to `to`, as wide as
 * the line at its inner end and coming to a point at the outer one.
 *
 * @param outer - Which end is the point.
 */
export declare function pointedEnd(track: Track, from: number, to: number, width: number, outer: "from" | "to"): PathPoint[];
/**
 * A path as SVG path data.
 *
 * @param ySign - −1 for a map whose y runs upwards, 1 when it already runs down.
 */
export declare function svgPath(points: PathPoint[], ySign: 1 | -1, closed?: boolean): string;
export {};
