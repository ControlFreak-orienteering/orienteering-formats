import type {
  AreaSymbol,
  LineDecorations,
  LineSymbol,
  MapObject,
  OcadColor,
  OcadLineStyle,
  OcadPoint,
  ParsedOcadMap,
  PointSymbol,
  PointSymbolElement,
  TextSymbol,
} from "./types.js";
import {
  grouped,
  layDashes,
  laySymbols,
  measure,
  placeAt,
  pointedEnd,
  runPath,
  shiftPath,
  slice,
  svgPath,
  type DashPattern,
  type DashUnit,
  type PathPoint,
  type Track,
} from "../line-layout.js";

/** OCAD stores font size in tenths of a point; convert to 1/100 mm (the map's own coordinate unit). */
const POINT_TENTHS_TO_HUNDREDTHS_MM = 3.52778;

/** Options for `renderMapSvg`. */
export interface RenderOptions {
  /** Include objects belonging to hidden symbols. Default: false. */
  exportHidden?: boolean;
}

/** A drawn OCAD map. */
export interface RenderedMap {
  /** Inner SVG markup (no outer <svg> tag); see `mapSvgMarkup` for a whole document. */
  innerMarkup: string;
  /** `viewBox` value matching the map's geometry, in 1/100 mm units, Y already flipped for screen display. */
  viewBox: string;
}

/**
 * One drawn shape, tagged with the paint-order of the specific color it
 * uses. A single object (e.g. a framed line, or an area with both a
 * solid fill and a hatch overprint in a different color) can contribute
 * several of these at different orders — see the "why per-piece" note
 * below.
 */
interface DrawOp {
  order: number;
  markup: string;
}

function colorOrder(map: ParsedOcadMap, colorNumber: number): number {
  return map.colorsByNumber.get(colorNumber)?.order ?? 0;
}

function push(
  ops: DrawOp[],
  map: ParsedOcadMap,
  colorNumber: number,
  markup: string,
): void {
  if (!markup) return;
  ops.push({ order: colorOrder(map, colorNumber), markup });
}

/**
 * Renders a parsed OCAD map to an SVG fragment. Point symbols, line symbols
 * (incl. double lines, framing and the symbols drawn along them, such as a
 * cliff's tags or a contour's slope lines), area symbols (incl. holes, bezier
 * curves, hatch lines and repeating-icon "structure" fills) are drawn.
 *
 * @param map - The map from `parseOcadFile`.
 * @param options - See `RenderOptions`.
 * @returns The SVG content and the `viewBox` that holds it.
 */
export function renderMapSvg(
  map: ParsedOcadMap,
  options: RenderOptions = {},
): RenderedMap {
  const exportHidden = options.exportHidden ?? false;
  const defs = collectPatternDefs(map);

  // Colors are defined top-layer-first in an .ocd file (color order 0 is
  // the frontmost/last-printed color, not the bottommost — the reverse of
  // what the name "first" might suggest), and every shape is printed
  // strictly in that order: every shape using a higher-order color is
  // drawn before every shape using a lower-order one, regardless of which
  // object or symbol it belongs to. A single object can itself use
  // several colors (a framed line's frame vs. its main stroke, an area's
  // solid fill vs. its hatch
  // overprint, ...), so — unlike sorting whole objects by one "primary"
  // color — each drawn piece below is tagged with its own color's order,
  // and every piece from every object is sorted together. Otherwise a
  // piece drawn in a late (high-order, "on top") color but attached to an
  // object whose other, earlier-order color got picked as "the" sort key
  // would wrongly end up underneath things it should print over, and
  // vice versa.
  const ops: DrawOp[] = [];
  for (const obj of map.objects) {
    const symbol = map.symbolsByNumber.get(obj.symNum);
    if (!symbol || (!exportHidden && symbol.hidden)) continue;
    try {
      if (symbol.kind === "line" && obj.kind === "line") {
        renderLineObject(obj, symbol, map, ops);
      } else if (symbol.kind === "area" && obj.kind === "area") {
        renderAreaObject(obj, symbol, map, ops);
      } else if (symbol.kind === "point" && obj.kind === "point") {
        renderPointObject(obj, symbol, map, ops);
      } else if (symbol.kind === "text" && obj.kind === "text") {
        renderTextObject(obj, symbol, map, ops);
      }
    } catch {
      // A single malformed object must never break the rest of the map.
    }
  }
  // Descending: color order 0 is frontmost (see note above), so it must
  // sort to the END of this array — SVG paints array-first as the bottom
  // layer and array-last as the top layer. Array.prototype.sort is
  // stable, so pieces that share a color order (including multiple
  // pieces from the same object) keep their original relative position —
  // e.g. a line's framing still stays under its own main stroke, and
  // same-color objects keep the file's own drawing order.
  ops.sort((a, b) => b.order - a.order);

  // Not `parts.push(...ops.map(...))`: spreading one argument per drawn
  // piece exceeds the engine's argument limit on large maps (hundreds of
  // thousands of pieces) and throws a RangeError.
  const body = ops.map((op) => op.markup).join("\n");
  const innerMarkup = defs ? `${defs}\n${body}` : body;

  const { minX, minY, maxX, maxY } = map.bounds;
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const viewBox = `${minX} ${-maxY} ${width} ${height}`;

  return { innerMarkup, viewBox };
}

function colorRgb(map: ParsedOcadMap, colorNumber: number): string {
  return map.colorsByNumber.get(colorNumber)?.rgb ?? "rgb(0,0,0)";
}

/**
 * Builds the `<defs>` block of `<pattern>` fills used for hatched and
 * "structure" (repeating-icon, e.g. dot or rock patterns) area symbols.
 * One symbol can need up to two hatch patterns (cross-hatch mode) plus a
 * structure pattern; every used area symbol is scanned once regardless of
 * how many objects use it, since a pattern definition doesn't depend on
 * the individual object it's later applied to.
 */
function collectPatternDefs(map: ParsedOcadMap): string {
  const pieces: string[] = [];
  for (const symbol of map.symbols) {
    if (symbol.kind !== "area") continue;
    if (symbol.hatchMode) {
      const hatchColor = colorRgb(map, symbol.hatchColor);
      pieces.push(
        hatchPatternDef(
          `hatch-${symbol.symNum}-1`,
          hatchColor,
          symbol.hatchLineWidth,
          symbol.hatchDistance,
          symbol.hatchAngle1Deg,
        ),
      );
      if (symbol.hatchMode === 2) {
        pieces.push(
          hatchPatternDef(
            `hatch-${symbol.symNum}-2`,
            hatchColor,
            symbol.hatchLineWidth,
            symbol.hatchDistance,
            symbol.hatchAngle2Deg,
          ),
        );
      }
    }
    if (symbol.structure) {
      pieces.push(structurePatternDef(`struct-${symbol.symNum}`, symbol, map));
    }
  }
  return pieces.length ? `<defs>${pieces.join("")}</defs>` : "";
}

/**
 * A tile of parallel lines: a thin rect (height = line width) repeated
 * every `distance` units, then rotated to the hatch angle. The tile width
 * is arbitrary (any positive value tiles seamlessly along the line
 * direction, since the rect spans the tile's full width).
 *
 * `rotate(-angleDeg)`, not `+angleDeg`: SVG's own `rotate()` turns a
 * positive angle clockwise on screen (its Y axis points down), while
 * every angle elsewhere in this renderer (see `renderPointObject`) is
 * applied as a true counter-clockwise map-space rotation and only
 * flipped to screen coordinates afterwards. Negating here keeps a given
 * hatch angle rotating the same visual direction as everything else.
 */
function hatchPatternDef(
  id: string,
  color: string,
  lineWidth: number,
  distance: number,
  angleDeg: number,
): string {
  const width = 40;
  const height = Math.max(1, distance);
  const thickness = Math.max(0.1, lineWidth);
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${width}" height="${height}" patternTransform="rotate(${-angleDeg})"><rect x="0" y="0" width="${width}" height="${thickness}" fill="${color}" /></pattern>`;
}

/**
 * A tile of the symbol's own point-graphic elements (`symbol.elements`),
 * repeated on a grid. Mode 1 is a plain grid (one icon per cell); mode 2
 * is a staggered/brick grid, built as a double-height tile holding one
 * full row plus a second row offset by half a cell — split across the
 * tile's left and right edges so it still repeats seamlessly.
 */
function structurePatternDef(
  id: string,
  symbol: AreaSymbol,
  map: ParsedOcadMap,
): string {
  const s = symbol.structure!;
  const w = Math.max(1, s.cellWidth);
  const ch = Math.max(1, s.cellHeight);
  const height = s.mode === 2 ? ch * 2 : ch;
  const anchors: [number, number][] =
    s.mode === 2
      ? [
          [w / 2, ch / 2],
          [0, ch * 1.5],
          [w, ch * 1.5],
        ]
      : [[w / 2, ch / 2]];

  const pieces = anchors.flatMap(([anchorX, anchorY]) =>
    symbol.elements.map((el) =>
      renderElement(
        el,
        (p) => ({ ...p, x: p.x + anchorX, y: p.y - anchorY }),
        map,
      ),
    ),
  );
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${w}" height="${height}" patternTransform="rotate(${-s.angleDeg})">${pieces.join("")}</pattern>`;
}

function renderLineObject(
  obj: MapObject,
  symbol: LineSymbol,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const tracks = lineTracks(obj.coordinates);
  const dashes = dashPattern(symbol);
  const pieces = tracks.map((track) => linePieces(track, symbol, dashes));
  const all = pieces.flatMap((p) => p.main);
  const d = all.map((piece) => svgPath(piece.points, -1, piece.closed)).join(" ");

  if (symbol.framing && symbol.framing.width > 0) {
    push(
      ops,
      map,
      symbol.framing.color,
      strokePath(
        d,
        colorRgb(map, symbol.framing.color),
        symbol.framing.width,
        symbol.framing.style,
      ),
    );
  }

  if (symbol.doubleLine) renderDoubleLine(tracks, symbol.doubleLine, map, ops);

  if (symbol.lineWidth > 0) {
    const color = colorRgb(map, symbol.lineColor);
    push(
      ops,
      map,
      symbol.lineColor,
      strokePath(d, color, symbol.lineWidth, symbol.lineStyle),
    );
    const points = pieces.flatMap((p) => p.points);
    push(
      ops,
      map,
      symbol.lineColor,
      fillPath(points.map((p) => svgPath(p, -1, true)).join(" "), color),
    );
  }

  if (symbol.decorations)
    renderLineDecorations(obj, symbol, symbol.decorations, tracks, map, ops);
}

/** A piece of a line to draw: a dash, or the whole line. */
interface LinePiece {
  points: PathPoint[];
  closed: boolean;
}

/** The whole line as one piece. */
function wholeLine(track: Track): LinePiece {
  return { points: slice(track, 0, track.length), closed: track.closed };
}

/** An object's coordinates as measured lines, one per sub-path (`holeStart`). */
function lineTracks(coordinates: OcadPoint[]): Track[] {
  const tracks: Track[] = [];
  let from = 0;
  for (let i = 1; i <= coordinates.length; i++) {
    if (i < coordinates.length && !coordinates[i]!.holeStart) continue;
    const part = coordinates.slice(from, i);
    from = i;
    if (part.length < 2) continue;
    const first = part[0]!;
    const last = part[part.length - 1]!;
    // Back where it started, and not just there and back again.
    const closed = part.length > 3 && first.x === last.x && first.y === last.y;
    const track = measure(
      part.map((p, k) => ({
        x: p.x,
        y: p.y,
        // OCAD marks the control points; here the point before them is marked.
        ...(part[k + 1]?.bezierFirst && part[k + 2]?.bezierSecond
          ? { curve: true }
          : {}),
      })),
      part.map((p) => (p.corner ? "corner" : p.dash ? "dash" : undefined)),
      closed,
    );
    if (track.length > 0) tracks.push(track);
  }
  return tracks;
}

/** What to draw of a line: its dashes, or all of it, and its pointed ends. */
function linePieces(
  track: Track,
  symbol: LineSymbol,
  dashes: DashPattern | null,
): { main: LinePiece[]; points: PathPoint[][] } {
  let from = 0;
  let to = track.length;
  const points: PathPoint[][] = [];
  if (symbol.offsets && !track.closed) {
    const { start, end } = symbol.offsets;
    const scale = Math.min(1, track.length / (start + end));
    from = start * scale;
    to = track.length - end * scale;
    if (isPointed(symbol.lineStyle)) {
      const width = symbol.lineWidth;
      points.push(
        pointedEnd(track, 0, from, width, "from"),
        pointedEnd(track, to, track.length, width, "to"),
      );
    }
    if (!(to - from > 1e-6)) return { main: [], points };
  }
  if (dashes) {
    return {
      main: layDashes(track, dashes, from, to).runs.map((run) => ({
        points: runPath(track, run),
        closed: false,
      })),
      points,
    };
  }
  if (from === 0 && to === track.length)
    return { main: [wholeLine(track)], points };
  return { main: [{ points: slice(track, from, to), closed: false }], points };
}

/** A double line: the fill between the side lines, and the side lines. */
function renderDoubleLine(
  tracks: Track[],
  dbl: NonNullable<LineSymbol["doubleLine"]>,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const whole = tracks.map(wholeLine);
  const length = dbl.dashLength ?? 0;
  const gap = dbl.dashGap ?? 0;
  const dashed =
    dbl.mode > 1 && length > 0 && gap > 0
      ? tracks.flatMap((track) =>
          layDashes(track, {
            unit: { dashes: [length], gaps: [] },
            gap,
            centreClosure: true,
          }).runs.map((run) => ({ points: runPath(track, run), closed: false })),
        )
      : whole;
  const path = (pieces: LinePiece[], shift: number) =>
    pieces
      .map((p) => svgPath(shiftPath(p.points, shift, p.closed), -1, p.closed))
      .join(" ");

  // The middle part: `width` is the distance *between* the side lines, not
  // the symbol's whole width. Filling the whole width made roads too wide,
  // and gave them the fill colour all the way out to the edge.
  if (dbl.fillOn && dbl.width > 0) {
    push(
      ops,
      map,
      dbl.fillColor,
      strokePath(
        path(dbl.mode === 4 ? dashed : whole, 0),
        colorRgb(map, dbl.fillColor),
        dbl.width,
        DOUBLE_LINE_STYLE,
      ),
    );
  }

  // The side lines. They lie outside the middle part, one on each side, and
  // are drawn one by one in their own colour and colour layer: a road
  // should have black edges around its brown fill, not be one wide brown
  // band. Without a fill (fillOn off) the side lines are the whole symbol,
  // and earlier nothing at all was drawn then.
  for (const side of [
    { width: dbl.leftWidth, color: dbl.leftColor, sign: 1, pieces: dashed },
    {
      width: dbl.rightWidth,
      color: dbl.rightColor,
      sign: -1,
      pieces: dbl.mode === 2 ? whole : dashed,
    },
  ]) {
    if (side.width <= 0) continue;
    const shift = (side.sign * (dbl.width + side.width)) / 2;
    push(
      ops,
      map,
      side.color,
      strokePath(
        path(side.pieces, shift),
        colorRgb(map, side.color),
        side.width,
        DOUBLE_LINE_STYLE,
      ),
    );
  }
}

/** A point along a line: where it is and which way the line goes there (radians, y up). */
interface LinePlace {
  x: number;
  y: number;
  angle: number;
}

/** A line flattened to straight pieces, with the corner points' indexes. */
interface FlatLine {
  points: { x: number; y: number }[];
  corners: number[];
}

/** Straight pieces per Bezier curve: plenty for symbols a millimetre apart. */
const BEZIER_STEPS = 12;

/**
 * The line as straight pieces, one per sub-path (`holeStart`), with Bezier
 * curves sampled. Control points are not part of the line; only the vertices
 * through which it passes can be corners.
 */
function flattenLine(points: OcadPoint[]): FlatLine[] {
  const lines: FlatLine[] = [];
  let current: FlatLine | null = null;
  let cp1: OcadPoint | null = null;
  let cp2: OcadPoint | null = null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (i > 0 && p.bezierFirst) {
      cp1 = p;
      continue;
    }
    if (i > 0 && p.bezierSecond) {
      cp2 = p;
      continue;
    }
    if (!current || p.holeStart) {
      current = { points: [{ x: p.x, y: p.y }], corners: [] };
      lines.push(current);
    } else {
      const from = current.points[current.points.length - 1]!;
      if (cp1 && cp2) {
        for (let k = 1; k <= BEZIER_STEPS; k++) {
          const t = k / BEZIER_STEPS;
          const u = 1 - t;
          const a = u * u * u;
          const b = 3 * u * u * t;
          const c = 3 * u * t * t;
          const e = t * t * t;
          current.points.push({
            x: a * from.x + b * cp1.x + c * cp2.x + e * p.x,
            y: a * from.y + b * cp1.y + c * cp2.y + e * p.y,
          });
        }
      } else {
        current.points.push({ x: p.x, y: p.y });
      }
    }
    cp1 = cp2 = null;
    if (p.corner) current.corners.push(current.points.length - 1);
  }
  return lines;
}

/** The direction from one point to another, in radians with y up. */
function heading(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.atan2(b.y - a.y, b.x - a.x);
}

/** The first point on a piece of real length, from `from` in steps of `step`. */
function nextDistinct(
  points: { x: number; y: number }[],
  from: number,
  step: number,
) {
  for (let j = from + step; j >= 0 && j < points.length; j += step) {
    const p = points[j]!;
    if (p.x !== points[from]!.x || p.y !== points[from]!.y) return p;
  }
  return null;
}

/**
 * Draws the symbols a line symbol puts along its line (see `LineDecorations`).
 *
 * The same element, colour and width repeats hundreds of times along a long
 * cliff, so the pieces are gathered per kind and drawn as one path each,
 * instead of one SVG element per tag.
 */
function renderLineDecorations(
  obj: MapObject,
  symbol: LineSymbol,
  decorations: LineDecorations,
  tracks: Track[],
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const strokes = new Map<
    string,
    { color: number; width: number; style?: OcadLineStyle; d: string[] }
  >();
  const fills = new Map<number, string[]>();
  const dots: { color: number; markup: string }[] = [];

  const draw = (elements: PointSymbolElement[], at: LinePlace) => {
    const cos = Math.cos(at.angle);
    const sin = Math.sin(at.angle);
    const place = (p: OcadPoint): OcadPoint => ({
      ...p,
      x: at.x + p.x * cos - p.y * sin,
      y: at.y + p.x * sin + p.y * cos,
    });
    for (const el of elements) {
      const points = el.points.map(place);
      if (el.type === "line") {
        if (el.lineWidth <= 0) continue;
        const key = `${el.color}|${el.lineWidth}|${el.lineStyle}`;
        const entry = strokes.get(key) ?? {
          color: el.color,
          width: el.lineWidth,
          ...(el.lineStyle === undefined ? {} : { style: el.lineStyle }),
          d: [],
        };
        entry.d.push(pathData(points, false));
        strokes.set(key, entry);
      } else if (el.type === "area") {
        const list = fills.get(el.color) ?? [];
        list.push(pathData(points, true));
        fills.set(el.color, list);
      } else {
        dots.push({
          color: el.color,
          markup: renderElement({ ...el, points }, (p) => p, map),
        });
      }
    }
  };

  const pattern = dashPattern(symbol);
  for (const track of tracks) {
    const { length } = track;
    const count = Math.max(1, decorations.primaryCount);
    const spread = (count - 1) * Math.max(0, decorations.primaryDistance);
    const { mainLength, endLength } = symbol.dashed;
    let primary: number[];
    let secondary: number[];
    if (pattern) {
      const dashes = layDashes(track, pattern);
      primary = dashes.gapCentres;
      secondary = dashes.unitCentres;
    } else {
      primary = laySymbols(
        track,
        mainLength,
        Math.max(0, endLength),
        spread,
        true,
        0,
        length,
        endLength > 0 ? 0.5 : DOT_ROUND_UP,
      );
      secondary = primary.slice(1).map((at, i) => (at + primary[i]!) / 2);
    }
    // Even the shortest line shows what kind of line it is.
    if (!primary.length) primary = [length / 2];
    for (const s of grouped(primary, count, decorations.primaryDistance, length))
      draw(decorations.primary, placeAt(track, s));
    if (decorations.secondary)
      for (const s of secondary)
        draw(decorations.secondary, placeAt(track, s));
  }

  for (const line of flattenLine(obj.coordinates)) {
    const pts = line.points;
    if (pts.length < 2) continue;

    if (decorations.corner.length) {
      for (const i of line.corners) {
        const p = pts[i]!;
        const before = nextDistinct(pts, i, -1);
        const after = nextDistinct(pts, i, 1);
        // Halfway between the directions in and out, so the symbol stands
        // square to the bend; at an end, the one direction there is.
        let angle: number;
        if (before && after) {
          const a = heading(before, p);
          const b = heading(p, after);
          angle = Math.atan2(
            Math.sin(a) + Math.sin(b),
            Math.cos(a) + Math.cos(b),
          );
        } else if (after) angle = heading(p, after);
        else if (before) angle = heading(before, p);
        else continue;
        draw(decorations.corner, { x: p.x, y: p.y, angle });
      }
    }

    if (decorations.start.length) {
      const after = nextDistinct(pts, 0, 1);
      if (after)
        draw(decorations.start, { ...pts[0]!, angle: heading(pts[0]!, after) });
    }
    if (decorations.end.length) {
      const last = pts.length - 1;
      const before = nextDistinct(pts, last, -1);
      if (before)
        draw(decorations.end, {
          ...pts[last]!,
          angle: heading(before, pts[last]!),
        });
    }
  }

  for (const s of strokes.values()) {
    push(
      ops,
      map,
      s.color,
      strokePath(
        s.d.join(" "),
        colorRgb(map, s.color),
        s.width,
        s.style,
      ),
    );
  }
  for (const [color, d] of fills)
    push(ops, map, color, fillPath(d.join(" "), colorRgb(map, color)));
  for (const dot of dots) push(ops, map, dot.color, dot.markup);
}

/**
 * A row of symbols without end lengths, such as a dotted boundary, gets one
 * more when this much of a spacing is left over, not half. Measured on 200
 * boundaries on two maps exported from OCAD; with end lengths, half is right.
 */
const DOT_ROUND_UP = 0.6;

/**
 * OCAD draws a dashed line shorter than this (1.3 mm on the map) without the
 * gap its symbol asks for. Measured: none at 1.31 mm and below, one at 1.32.
 */
const SHORTEST_DASHED = 131.5;

/**
 * The dash pattern of a line symbol, or null when it is not dashed.
 *
 * OCAD builds a line of main lengths with main gaps between, and an end length
 * at each end. A secondary gap is *cut out of* the middle of each main length,
 * and the end gap likewise out of each end length.
 */
function dashPattern(symbol: LineSymbol): DashPattern | null {
  const { mainLength, mainGap, secondaryGap, endLength, endGap } =
    symbol.dashed;
  if (!(mainLength > 0) || !(mainGap > 0 || secondaryGap > 0)) return null;
  // A gap longer than the dash it is cut from leaves nothing to draw.
  if (secondaryGap >= mainLength) return null;
  const unit = (length: number, gap: number): DashUnit =>
    gap > 0 && gap < length
      ? { dashes: [(length - gap) / 2, (length - gap) / 2], gaps: [gap] }
      : { dashes: [length], gaps: [] };
  return {
    unit: unit(mainLength, secondaryGap),
    gap: Math.max(0, mainGap),
    ...(endLength > 0 ? { end: unit(endLength, endGap) } : {}),
    ...(symbol.minGaps === undefined ? {} : { minGaps: { count: symbol.minGaps, from: SHORTEST_DASHED } }),
  };
}

function renderAreaObject(
  obj: MapObject,
  symbol: AreaSymbol,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const d = pathData(obj.coordinates, true);

  // A solid base fill and a hatch/structure pattern can both be present
  // on the same symbol (e.g. a light green tint under a dot pattern), so
  // these layer rather than being mutually exclusive — and each layers in
  // at its own color's paint order, not necessarily together.
  if (symbol.fillOn) {
    push(
      ops,
      map,
      symbol.fillColor,
      fillPath(d, colorRgb(map, symbol.fillColor)),
    );
  }
  if (symbol.hatchMode) {
    push(
      ops,
      map,
      symbol.hatchColor,
      fillPath(d, `url(#hatch-${symbol.symNum}-1)`),
    );
    if (symbol.hatchMode === 2) {
      push(
        ops,
        map,
        symbol.hatchColor,
        fillPath(d, `url(#hatch-${symbol.symNum}-2)`),
      );
    }
  }
  if (symbol.structure) {
    // A structure fill can tile several differently-colored elements (see
    // structurePatternDef); there's no single "the" color for the tile as
    // a whole, so it sorts at the topmost (lowest-numbered, see the note
    // in renderMapSvg) of its elements' orders — structure fills are
    // small repeated icons (dots, rocks, ...) that are meant to sit on
    // top of the plainer colors under them.
    const structureOrder = Math.min(
      ...symbol.elements.map((el) => colorOrder(map, el.color)),
      Number.MAX_SAFE_INTEGER,
    );
    ops.push({
      order: structureOrder,
      markup: fillPath(d, `url(#struct-${symbol.symNum})`),
    });
  }

  if (symbol.borderSymbolNumber) {
    const borderSymbol = map.symbolsByNumber.get(symbol.borderSymbolNumber);
    if (borderSymbol?.kind === "line") {
      renderLineObject({ ...obj, kind: "line" }, borderSymbol, map, ops);
    }
  }
}

function renderPointObject(
  obj: MapObject,
  symbol: PointSymbol,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const angleRad = (obj.angle * Math.PI) / 180;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const origin = obj.coordinates[0] ?? { x: 0, y: 0 };

  const placed = (p: OcadPoint): OcadPoint => ({
    ...p,
    x: origin.x + p.x * cos - p.y * sin,
    y: origin.y + p.x * sin + p.y * cos,
  });

  // A point symbol's elements can mix colors (e.g. a two-tone control
  // description), so each element is its own draw op rather than one
  // fixed `<g>` — otherwise the whole symbol would sort as a unit at
  // whichever color happened to be listed first.
  for (const el of symbol.elements) {
    push(ops, map, el.color, renderElement(el, placed, map));
  }
}

function renderElement(
  el: PointSymbolElement,
  place: (p: OcadPoint) => OcadPoint,
  map: ParsedOcadMap,
): string {
  const color = colorRgb(map, el.color);
  const points = el.points.map(place);
  switch (el.type) {
    case "line":
      return strokePath(
        pathData(points, false),
        color,
        el.lineWidth,
        el.lineStyle,
      );
    case "area":
      return fillPath(pathData(points, true), color);
    case "circle": {
      const c = points[0] ?? { x: 0, y: 0 };
      return `<circle cx="${c.x}" cy="${-c.y}" r="${el.diameter / 2}" fill="none" stroke="${color}" stroke-width="${el.lineWidth}" />`;
    }
    case "dot": {
      const c = points[0] ?? { x: 0, y: 0 };
      return `<circle cx="${c.x}" cy="${-c.y}" r="${el.diameter / 2}" fill="${color}" />`;
    }
  }
}

function renderTextObject(
  obj: MapObject,
  symbol: TextSymbol,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const p = obj.coordinates[0];
  if (!p || !obj.text) return;
  const fontSize = symbol.fontSize * POINT_TENTHS_TO_HUNDREDTHS_MM;
  const anchor =
    symbol.alignmentHorizontal === "center"
      ? "middle"
      : symbol.alignmentHorizontal === "right"
        ? "end"
        : "start";
  const lines = obj.text.split("\n");
  const tspans = lines
    .map(
      (line, i) =>
        `<tspan x="${p.x}" y="${-p.y + i * fontSize * 1.2}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const markup = `<text x="${p.x}" y="${-p.y}" fill="${colorRgb(map, symbol.fontColor)}" font-family="${escapeXml(symbol.fontName || "sans-serif")}" font-size="${fontSize}" font-weight="${symbol.bold ? "bold" : "normal"}" font-style="${symbol.italic ? "italic" : "normal"}" text-anchor="${anchor}">${tspans}</text>`;
  push(ops, map, symbol.fontColor, markup);
}

/** OCAD stores no style for a double line's fill and side lines: flat ends, sharp corners. */
const DOUBLE_LINE_STYLE: OcadLineStyle = 4;

/** Whether a line style has pointed ends, see `OcadLineStyle`. */
const isPointed = (style: OcadLineStyle | undefined) =>
  style === 2 || style === 3 || style === 6;

/** An OCAD line style as SVG's line cap and join, see `OcadLineStyle`. */
function capAndJoin(style: OcadLineStyle): { cap: string; join: string } {
  switch (style) {
    case 1:
      return { cap: "round", join: "round" };
    // Pointed ends are drawn as shapes of their own, see `linePieces`. OCAD
    // always rounds the corners of these lines, whatever the number says.
    case 2:
    case 3:
    case 6:
      return { cap: "butt", join: "round" };
    case 4:
      return { cap: "butt", join: "miter" };
    default:
      return { cap: "butt", join: "bevel" };
  }
}

/**
 * A stroked path. The ends matter for more than looks: round ends stick out
 * half the line's width into each gap of a dashed line, and closed a vehicle
 * track's gaps (0.25 mm in a 0.35 mm line), so that it looked like a road.
 */
function strokePath(
  d: string,
  color: string,
  width: number,
  style: OcadLineStyle = 1,
): string {
  if (width <= 0 || !d) return "";
  const { cap, join } = capAndJoin(style);
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="${cap}" stroke-linejoin="${join}" />`;
}

function fillPath(d: string, color: string, opacity = 1): string {
  if (!d) return "";
  return `<path d="${d}" fill="${color}" fill-rule="evenodd" fill-opacity="${opacity}" />`;
}

/**
 * Converts OCAD's flagged vertex list into an SVG path `d` string,
 * following the sub-path/hole and Bezier-curve flags on each vertex.
 * A line that ends where it starts is closed, so that the corner there is
 * drawn like the others and not as two ends.
 * Y is negated throughout so map "up" renders as screen "up" (SVG's Y
 * axis points down).
 */
function pathData(points: OcadPoint[], closeSubPaths: boolean): string {
  if (points.length === 0) return "";
  const segments: string[] = [];
  let subPathStart = points[0]!;
  let pendingCp1: OcadPoint | null = null;
  let pendingCp2: OcadPoint | null = null;
  let startIndex = 0;
  const endsAtStart = (last: number) =>
    last - startIndex >= 3 &&
    points[last]!.x === subPathStart.x &&
    points[last]!.y === subPathStart.y;

  segments.push(`M ${subPathStart.x} ${-subPathStart.y}`);

  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (i === 0) continue;

    if (p.bezierFirst) {
      pendingCp1 = p;
      continue;
    }
    if (p.bezierSecond) {
      pendingCp2 = p;
      continue;
    }
    if (p.holeStart) {
      if (closeSubPaths)
        segments.push(`L ${subPathStart.x} ${-subPathStart.y} Z`);
      else if (endsAtStart(i - 1)) segments.push("Z");
      startIndex = i;
      subPathStart = p;
      segments.push(`M ${p.x} ${-p.y}`);
      continue;
    }
    if (pendingCp1 && pendingCp2) {
      segments.push(
        `C ${pendingCp1.x} ${-pendingCp1.y} ${pendingCp2.x} ${-pendingCp2.y} ${p.x} ${-p.y}`,
      );
      pendingCp1 = pendingCp2 = null;
    } else {
      segments.push(`L ${p.x} ${-p.y}`);
    }
  }

  if (closeSubPaths) segments.push(`L ${subPathStart.x} ${-subPathStart.y} Z`);
  else if (endsAtStart(points.length - 1)) segments.push("Z");

  return segments.join(" ");
}

/**
 * Characters XML 1.0 forbids outright: control characters other than
 * tab/LF/CR, the two non-characters U+FFFE/U+FFFF, and unpaired
 * surrogates. Map text can contain them (garbage in a text object, an
 * odd font name), and DOMParser rejects the *whole* document over a
 * single one — so they are dropped rather than escaped.
 */
/* eslint-disable no-control-regex -- matching the forbidden control characters is the whole point here */
const INVALID_XML_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
/* eslint-enable no-control-regex */

export function escapeXml(s: string): string {
  return s
    .replace(INVALID_XML_CHARS, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
