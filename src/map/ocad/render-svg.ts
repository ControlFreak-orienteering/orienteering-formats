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
  layDecreasing,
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
  const patterns = new PatternDefs(map);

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
    if (!symbol || (!exportHidden && (symbol.hidden || obj.hidden))) continue;
    try {
      if (symbol.kind === "line" && obj.kind === "line") {
        renderLineObject(obj, symbol, map, ops);
      } else if (symbol.kind === "area" && obj.kind === "area") {
        renderAreaObject(obj, symbol, map, ops, patterns);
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
  const defs = patterns.markup();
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
 * The `<pattern>` fills of hatched and "structure" (repeating-icon, e.g. dot or rock
 * patterns) area symbols, made as objects need them: an object's own angle turns its
 * symbol's patterns, so one symbol can need several of each.
 */
class PatternDefs {
  private readonly defs = new Map<string, string>();

  constructor(private readonly map: ParsedOcadMap) {}

  /** The id of the pattern for one of the symbol's hatch directions (1 or 2), turned `objectAngle` degrees. */
  hatch(symbol: AreaSymbol, which: 1 | 2, objectAngle: number): string {
    const id = `hatch-${symbol.symNum}-${which}${angleSuffix(objectAngle)}`;
    if (!this.defs.has(id)) {
      this.defs.set(
        id,
        hatchPatternDef(
          id,
          colorRgb(this.map, symbol.hatchColor),
          symbol.hatchLineWidth,
          symbol.hatchDistance,
          (which === 1 ? symbol.hatchAngle1Deg : symbol.hatchAngle2Deg) + objectAngle,
        ),
      );
    }
    return id;
  }

  /** The id of the symbol's structure pattern, turned `objectAngle` degrees. */
  structure(symbol: AreaSymbol, objectAngle: number): string {
    const id = `struct-${symbol.symNum}${angleSuffix(objectAngle)}`;
    if (!this.defs.has(id))
      this.defs.set(id, structurePatternDef(id, symbol, this.map, objectAngle));
    return id;
  }

  /** The `<defs>` block, or nothing when no pattern was needed. */
  markup(): string {
    return this.defs.size ? `<defs>${[...this.defs.values()].join("")}</defs>` : "";
  }
}

/** The part of a pattern's id that says how far its object turned it; none for an unturned one. */
const angleSuffix = (angle: number) => {
  const tenths = Math.round((((angle % 360) + 360) % 360) * 10);
  return tenths ? `-r${tenths}` : "";
};

/**
 * A tile of parallel lines: a thin rect (height = line width) repeated
 * every `distance` units, then rotated to the hatch angle. The tile width
 * is arbitrary (any positive value tiles seamlessly along the line
 * direction, since the rect spans the tile's full width).
 *
 * The lines are centred on the grid through the map's origin, as OCAD draws
 * them, so the one on the tile's edge is drawn as two halves.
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
  const thickness = Math.min(height, Math.max(0.1, lineWidth));
  const half = thickness / 2;
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${width}" height="${height}" patternTransform="rotate(${-angleDeg})"><rect x="0" y="0" width="${width}" height="${half}" fill="${color}" /><rect x="0" y="${height - half}" width="${width}" height="${half}" fill="${color}" /></pattern>`;
}

/** How far from its own origin an element reaches. */
function elementReach(el: PointSymbolElement): number {
  const edge = el.type === "line" ? el.lineWidth / 2 : el.type === "area" ? 0 : el.diameter / 2 + el.lineWidth / 2;
  return Math.max(0, ...el.points.map((p) => Math.hypot(p.x, p.y))) + edge;
}

/** No pattern needs more of its neighbours than this many cells away. */
const MAX_STRUCTURE_NEIGHBOURS = 4;

/**
 * A tile of the symbol's own point-graphic elements (`symbol.elements`),
 * repeated on a grid through the map's origin: the icon stands on every grid
 * point. Mode 1 is a plain grid; in mode 2 every other row is moved half a
 * cell sideways, so the tile is two rows high.
 *
 * The symbol's angle turns the grid, and the object's angle turns grid and icons alike.
 * An icon may reach outside its own cell, so each tile also draws the parts
 * of its neighbours' icons that reach into it.
 */
function structurePatternDef(
  id: string,
  symbol: AreaSymbol,
  map: ParsedOcadMap,
  objectAngle = 0,
): string {
  const s = symbol.structure!;
  const w = Math.max(1, s.cellWidth);
  const ch = Math.max(1, s.cellHeight);
  const rows = s.mode === 2 ? 2 : 1;
  const height = ch * rows;
  const reach = Math.max(0, ...symbol.elements.map(elementReach));
  const nx = Math.min(MAX_STRUCTURE_NEIGHBOURS, Math.ceil(reach / w));
  const ny = Math.min(MAX_STRUCTURE_NEIGHBOURS, Math.ceil(reach / ch));
  // The symbol's angle turns the grid but not the icons on it, so they are turned back.
  const turn = (s.angleDeg * Math.PI) / 180;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const pieces: string[] = [];
  for (let j = -ny; j <= rows + ny; j++) {
    // Rows are counted downwards on the screen; every other one is moved in mode 2.
    const shift = s.mode === 2 && j % 2 !== 0 ? w / 2 : 0;
    for (let i = -nx - 1; i <= 1 + nx; i++) {
      const anchorX = i * w + shift;
      const anchorY = j * ch;
      if (anchorX < -reach || anchorX > w + reach) continue;
      for (const el of symbol.elements)
        pieces.push(
          renderElement(
            el,
            (p) => ({
              ...p,
              x: p.x * cos + p.y * sin + anchorX,
              y: -p.x * sin + p.y * cos - anchorY,
            }),
            map,
          ),
        );
    }
  }
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${w}" height="${height}" patternTransform="rotate(${-(s.angleDeg + objectAngle)})">${pieces.join("")}</pattern>`;
}

/** More whole icons than this in one area are drawn as a cut-off pattern instead. */
const MAX_WHOLE_ICONS = 40000;

/** Whether a point lies inside the rings, counting a ring inside a ring as a hole. */
function insideRings(rings: FlatLine[], x: number, y: number): boolean {
  let inside = false;
  for (const { points } of rings)
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i]!;
      const b = points[j]!;
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x)
        inside = !inside;
    }
  return inside;
}

/** Points on an element's outline, about its icon's own origin, to test where it lies. */
function elementSamples(el: PointSymbolElement): { x: number; y: number }[] {
  if (el.type === "line" || el.type === "area") return el.points;
  const r = el.diameter / 2 + (el.type === "circle" ? el.lineWidth / 2 : 0);
  return el.points.flatMap((p) =>
    Array.from({ length: 8 }, (_, k) => ({
      x: p.x + r * Math.cos((k * Math.PI) / 4),
      y: p.y + r * Math.sin((k * Math.PI) / 4),
    })),
  );
}

/**
 * The icons of a structure whose draw mode keeps their elements whole (`drawMode` 1–3),
 * each element drawn by itself where the mode has it, on the grid of
 * `structurePatternDef`.
 * Null when there would be too many, and the cut-off pattern has to do.
 */
function wholeStructureIcons(
  obj: MapObject,
  symbol: AreaSymbol,
  map: ParsedOcadMap,
): string | null {
  const s = symbol.structure!;
  const w = Math.max(1, s.cellWidth);
  const ch = Math.max(1, s.cellHeight);
  const rings = flattenLine(obj.coordinates);
  const all = rings.flatMap((r) => r.points);
  if (!all.length) return "";
  const reach = Math.max(0, ...symbol.elements.map(elementReach));
  // Grid coordinates have y down, as in the pattern: the map turned by the angles.
  const turn = ((s.angleDeg + obj.angle) * Math.PI) / 180;
  const C = Math.cos(turn);
  const S = Math.sin(turn);
  const toGrid = (p: { x: number; y: number }) => ({
    x: p.x * C + p.y * S,
    y: p.x * S - p.y * C,
  });
  const grid = all.map(toGrid);
  const span = (values: number[], cell: number) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of values) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [Math.floor((lo - reach) / cell) - 1, Math.ceil((hi + reach) / cell) + 1] as const;
  };
  const [i0, i1] = span(grid.map((p) => p.x), w);
  const [j0, j1] = span(grid.map((p) => p.y), ch);
  if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_WHOLE_ICONS) return null;

  // The symbol's angle turns the grid but not the icons on it, so they are turned back.
  const own = (s.angleDeg * Math.PI) / 180;
  const cos = Math.cos(own);
  const sin = Math.sin(own);
  const elements = symbol.elements.map((el) => {
    const samples = elementSamples(el);
    const n = Math.max(1, el.points.length);
    // A dot's own point, and the middle of a line's or an outline's points.
    const centre = {
      x: el.points.reduce((sum, p) => sum + p.x, 0) / n,
      y: el.points.reduce((sum, p) => sum + p.y, 0) / n,
    };
    return { el, samples, centre };
  });
  const pieces: string[] = [];
  for (let j = j0; j <= j1; j++) {
    const shift = s.mode === 2 && j % 2 !== 0 ? w / 2 : 0;
    for (let i = i0; i <= i1; i++) {
      const ax = i * w + shift;
      const ay = j * ch;
      const place = <P extends { x: number; y: number }>(p: P): P => {
        const gx = p.x * cos + p.y * sin + ax;
        const gy = p.x * sin - p.y * cos + ay;
        return { ...p, x: gx * C + gy * S, y: gx * S - gy * C };
      };
      const isIn = (p: { x: number; y: number }) => {
        const at = place(p);
        return insideRings(rings, at.x, at.y);
      };
      // OCAD decides for each element of the icon by itself.
      for (const { el, samples, centre } of elements) {
        const drawn =
          s.drawMode === 2
            ? isIn(centre)
            : s.drawMode === 1
              ? isIn(centre) && samples.every(isIn)
              : isIn(centre) || samples.some(isIn);
        if (drawn) pieces.push(renderElement(el, place, map));
      }
    }
  }
  return pieces.join("");
}

function renderLineObject(
  obj: MapObject,
  symbol: LineSymbol,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const laid = lineTracks(obj.coordinates);
  const tracks = laid.map((l) => l.track);
  const dashes = dashPattern(symbol);
  const pieces = laid.map((l) => linePieces(l.track, symbol, dashes, l.gap));
  const path = (list: LinePiece[]) =>
    list.map((piece) => svgPath(piece.points, -1, piece.closed)).join(" ");
  const d = path(pieces.flatMap((p) => p.main));

  if (symbol.framing && symbol.framing.width > 0) {
    push(
      ops,
      map,
      symbol.framing.color,
      // The framing is never dashed: under a dashed line it runs on through the gaps.
      strokePath(
        dashes
          ? path(laid.flatMap((l) => linePieces(l.track, symbol, null, l.gap).main))
          : d,
        colorRgb(map, symbol.framing.color),
        symbol.framing.width,
        symbol.framing.style,
      ),
    );
  }

  if (symbol.doubleLine) renderDoubleLine(laid, symbol.doubleLine, map, ops);

  if (symbol.lineWidth > 0) {
    const color = colorRgb(map, symbol.lineColor);
    push(
      ops,
      map,
      symbol.lineColor,
      strokePath(
        d,
        color,
        symbol.lineWidth,
        // Without pointed ends to draw, style 3 is a round line like style 1.
        symbol.lineStyle === 3 && !symbol.offsets ? 1 : symbol.lineStyle,
      ),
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
    renderLineDecorations(obj, symbol, symbol.decorations, laid, map, ops);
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

/** A stretch of a line, as distances from its start. */
type Range = [from: number, to: number];

/** A measured line, and the stretches where parts of it are left out (see `OcadPoint.gap`). */
interface LaidLine {
  track: Track;
  gap: Range[];
  noLeft: Range[];
  noRight: Range[];
}

/** The stretches from each point that has `flag` to the point after it. */
function flagged(
  part: OcadPoint[],
  track: Track,
  flag: "gap" | "noLeft" | "noRight",
): Range[] {
  const out: Range[] = [];
  for (let i = 0; i < part.length - 1; i++) {
    if (!part[i]![flag] || part[i]!.bezierFirst || part[i]!.bezierSecond) continue;
    let next = i + 1;
    while (next < part.length - 1 && (part[next]!.bezierFirst || part[next]!.bezierSecond)) next++;
    const from = track.pointAt[i]!;
    const to = track.pointAt[next]!;
    if (!(to > from)) continue;
    const last = out[out.length - 1];
    if (last && from - last[1] < 1e-6) last[1] = to;
    else out.push([from, to]);
  }
  return out;
}

/**
 * What is left of `runs` when the stretches in `off` are taken away. A closed line's
 * last run can pass its start (see `DashLayout.runs`); `length` is the line's length then.
 */
function cut(runs: Range[], off: Range[], length = 0): Range[] {
  if (!off.length) return runs;
  const all = length > 0 ? [...off, ...off.map(([a, b]): Range => [a + length, b + length])] : off;
  const out: Range[] = [];
  for (const run of runs) {
    let at = run[0];
    for (const [a, b] of all) {
      if (b <= at || a >= run[1]) continue;
      if (a - at > 1e-6) out.push([at, a]);
      at = Math.max(at, b);
    }
    if (run[1] - at > 1e-6) out.push([at, run[1]]);
  }
  return out;
}

/** Whether the place `s` lies in one of the stretches. */
const within = (s: number, ranges: Range[]) =>
  ranges.some(([a, b]) => s > a + 1e-6 && s < b - 1e-6);

/** An object's coordinates as measured lines, one per sub-path (`holeStart`). */
function lineTracks(coordinates: OcadPoint[]): LaidLine[] {
  const tracks: LaidLine[] = [];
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
      // Where a gap or a missing side line starts or stops, OCAD ends the dashes and the
      // symbols along the line and starts them anew, as at a corner point.
      part.map((p, k) =>
        p.corner || (k > 0 && drawnChanges(part[k - 1]!, p))
          ? "corner"
          : p.dash
            ? "dash"
            : undefined,
      ),
      closed,
    );
    if (track.length > 0)
      tracks.push({
        track,
        gap: flagged(part, track, "gap"),
        noLeft: flagged(part, track, "noLeft"),
        noRight: flagged(part, track, "noRight"),
      });
  }
  return tracks;
}

/**
 * Whether what is drawn from `b` on is other than what is drawn from `a` on: the line
 * itself (a gap) or either side line.
 */
const drawnChanges = (a: OcadPoint, b: OcadPoint) =>
  !a.gap !== !b.gap || !a.noLeft !== !b.noLeft || !a.noRight !== !b.noRight;

/** What to draw of a line: its dashes, or all of it, and its pointed ends. */
function linePieces(
  track: Track,
  symbol: LineSymbol,
  dashes: DashPattern | null,
  off: Range[] = [],
): { main: LinePiece[]; points: PathPoint[][] } {
  const pieces = (runs: Range[]): LinePiece[] =>
    cut(runs, off, track.closed ? track.length : 0).map((run) => ({
      points: runPath(track, run),
      closed: false,
    }));
  let from = 0;
  let to = track.length;
  const points: PathPoint[][] = [];
  if (symbol.offsets) {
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
    return { main: pieces(layDashes(track, dashes, from, to).runs), points };
  }
  if (from === 0 && to === track.length && !off.length)
    return { main: [wholeLine(track)], points };
  return { main: pieces([[from, to]]), points };
}

/** A double line: the fill between the side lines, and the side lines. */
function renderDoubleLine(
  laid: LaidLine[],
  dbl: NonNullable<LineSymbol["doubleLine"]>,
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const length = dbl.dashLength ?? 0;
  const gap = dbl.dashGap ?? 0;
  const isDashed = dbl.mode > 1 && length > 0 && gap > 0;
  // The line's pieces, whole or dashed, without the stretches the object leaves out.
  const part = (dashed: boolean, which: "gap" | "noLeft" | "noRight") =>
    laid.flatMap((l): LinePiece[] => {
      const off = l[which];
      if (!dashed && !off.length) return [wholeLine(l.track)];
      const runs: Range[] = dashed
        ? layDashes(l.track, {
            unit: { dashes: [length], gaps: [] },
            gap,
            centreClosure: true,
          }).runs
        : [[0, l.track.length]];
      return cut(runs, off, l.track.closed ? l.track.length : 0).map((run) => ({
        points: runPath(l.track, run),
        closed: false,
      }));
    });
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
        path(part(isDashed && dbl.mode === 4, "gap"), 0),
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
    {
      width: dbl.leftWidth,
      color: dbl.leftColor,
      sign: 1,
      pieces: part(isDashed, "noLeft"),
    },
    {
      width: dbl.rightWidth,
      color: dbl.rightColor,
      sign: -1,
      pieces: part(isDashed && dbl.mode !== 2, "noRight"),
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
  laid: LaidLine[],
  map: ParsedOcadMap,
  ops: DrawOp[],
): void {
  const strokes = new Map<
    string,
    { color: number; width: number; style?: OcadLineStyle; d: string[] }
  >();
  const fills = new Map<number, string[]>();
  const dots: { color: number; markup: string }[] = [];

  const draw = (elements: PointSymbolElement[], at: LinePlace, scale = 1) => {
    const cos = Math.cos(at.angle) * scale;
    const sin = Math.sin(at.angle) * scale;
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
  for (const { track, gap: off } of laid) {
    const { length } = track;
    // None at all with a count of 0, which is how OCAD turns a symbol's tags off.
    const count = Math.max(0, Math.floor(decorations.primaryCount));
    const { mainLength, endLength } = symbol.dashed;
    // The symbols keep away from the line's ends as the line itself does.
    let from = 0;
    let to = length;
    if (symbol.offsets) {
      const { start, end } = symbol.offsets;
      const scale = Math.min(1, length / (start + end));
      from = start * scale;
      to = length - end * scale;
    }
    let primary: number[];
    let secondary: number[];
    if (pattern) {
      const dashes = layDashes(track, pattern, from, to);
      primary = dashes.gapCentres;
      secondary = dashes.unitCentres;
    } else {
      primary = laySymbols(
        track,
        mainLength,
        Math.max(0, endLength),
        // Symbols standing together are centred on their place: the main length runs
        // from one group's middle to the next one's.
        0,
        true,
        from,
        to,
        endLength > 0
          ? 0.5
          : 0.5 + Math.min(DOT_ROUND_UP - 0.5, DOT_ROUND_UP_MOST / Math.max(1, mainLength)),
        true,
        // Even the shortest line has one, also where the symbol asks for none.
        Math.max(1, symbol.minGaps ?? 1),
      );
      secondary = primary.slice(1).map((at, i) => (at + primary[i]!) / 2);
    }
    // Even the shortest line shows what kind of line it is.
    if (!primary.length) primary = [(from + to) / 2];
    const { decrease } = decorations;
    if (decrease && !pattern && count > 0) {
      const places = layDecreasing(
        from,
        to,
        mainLength,
        Math.max(0, endLength),
        decrease.mode === 2,
        decrease.last / 100,
      );
      for (const { at, scale } of places)
        if (!within(at, off)) draw(decorations.primary, placeAt(track, at), scale);
    } else if (count > 0)
      for (const s of grouped(primary, count, decorations.primaryDistance, length))
        if (!within(s, off)) draw(decorations.primary, placeAt(track, s));
    if (decorations.secondary)
      for (const s of secondary)
        if (!within(s, off)) draw(decorations.secondary, placeAt(track, s));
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
        // OCAD makes the symbol larger the sharper the bend, as a mitred corner
        // reaches further out: by one over the cosine of half the turn.
        let scale = 1;
        if (before && after) {
          const a = heading(before, p);
          const b = heading(p, after);
          angle = Math.atan2(
            Math.sin(a) + Math.sin(b),
            Math.cos(a) + Math.cos(b),
          );
          const halfTurn = Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) / 2;
          scale = Math.min(MAX_CORNER_SCALE, 1 / Math.max(Math.cos(halfTurn), 1e-6));
        } else if (after) angle = heading(p, after);
        else if (before) angle = heading(before, p);
        else continue;
        draw(decorations.corner, { x: p.x, y: p.y, angle }, scale);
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

/** A corner symbol grows no more than this, however sharp the bend. */
const MAX_CORNER_SCALE = 4;

/**
 * A row of symbols without end lengths, such as a dotted boundary, gets one
 * more when this much of a spacing is left over, not half. Measured on 200
 * boundaries on two maps exported from OCAD; with end lengths, half is right.
 */
const DOT_ROUND_UP = 0.6;

/**
 * But never more than this much longer than half a spacing, in map units: symbols
 * 4 mm apart get one more with 0.525 of a spacing left over.
 */
const DOT_ROUND_UP_MOST = 8;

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
    // Without an end length the line starts and ends with a main gap.
    ...(endLength > 0
      ? { end: unit(endLength, endGap) }
      : mainGap > 0
        ? { end: { dashes: [0], gaps: [] } }
        : {}),
    ...(symbol.minGaps === undefined ? {} : { minGaps: { count: symbol.minGaps, from: SHORTEST_DASHED } }),
  };
}

function renderAreaObject(
  obj: MapObject,
  symbol: AreaSymbol,
  map: ParsedOcadMap,
  ops: DrawOp[],
  patterns: PatternDefs,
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
      fillPath(d, `url(#${patterns.hatch(symbol, 1, obj.angle)})`),
    );
    if (symbol.hatchMode === 2) {
      push(
        ops,
        map,
        symbol.hatchColor,
        fillPath(d, `url(#${patterns.hatch(symbol, 2, obj.angle)})`),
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
    const whole = symbol.structure.drawMode
      ? wholeStructureIcons(obj, symbol, map)
      : null;
    ops.push({
      order: structureOrder,
      markup:
        whole ?? fillPath(d, `url(#${patterns.structure(symbol, obj.angle)})`),
    });
  }

  if (symbol.borderSymbolNumber) {
    const borderSymbol = map.symbolsByNumber.get(symbol.borderSymbolNumber);
    if (borderSymbol?.kind === "line") {
      renderLineObject(
        { ...obj, kind: "line", coordinates: closedRings(obj.coordinates) },
        borderSymbol,
        map,
        ops,
      );
    }
  }
}

/**
 * An area's outline as closed lines: each sub-path gets its first point again at the
 * end when it does not end there. OCAD draws the border all the way round an area
 * whose last point was left open.
 */
function closedRings(coordinates: OcadPoint[]): OcadPoint[] {
  const out: OcadPoint[] = [];
  let first: OcadPoint | undefined;
  const close = () => {
    const last = out[out.length - 1];
    if (first && last && (last.x !== first.x || last.y !== first.y))
      out.push({ x: first.x, y: first.y, bezierFirst: false, bezierSecond: false, corner: false, holeStart: false });
  };
  coordinates.forEach((p, i) => {
    if (i === 0 || p.holeStart) {
      close();
      first = p;
    }
    out.push(p);
  });
  close();
  return out;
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

/**
 * The height of capital letters and the width of a space, in font sizes. Arial's, which
 * the common map fonts are close to: the browser draws the text, and its font's own
 * measures cannot be asked for here.
 */
const CAP_HEIGHT = 0.716;
const SPACE_WIDTH = 0.278;

/** Two decimals are plenty for a length in 1/100 mm. */
const short = (n: number) => Math.round(n * 100) / 100;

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
  const lines = obj.text.split(/\r?\n/);
  const lineHeight = (fontSize * (symbol.lineSpacing ?? 120)) / 100;
  // The first line's baseline, below the point by the capitals' height or half of it.
  const baseline =
    -p.y +
    (symbol.alignmentVertical === "top"
      ? CAP_HEIGHT * fontSize
      : symbol.alignmentVertical === "middle"
        ? (CAP_HEIGHT * fontSize) / 2
        : 0);
  const tspans = lines
    .map(
      (line, i) =>
        `<tspan x="${p.x}" y="${baseline + i * lineHeight}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  // OCAD counts both spacings in space widths. Its character spacing is not added to
  // the spaces themselves, which is taken back out of the word spacing here.
  const space = SPACE_WIDTH * fontSize;
  const letter = ((symbol.characterSpacing ?? 0) / 100) * space;
  const word = (((symbol.wordSpacing ?? 100) - 100) / 100) * space - letter;
  const spacing =
    (letter ? ` letter-spacing="${short(letter)}"` : "") +
    (Math.abs(word) > 1e-6 ? ` word-spacing="${short(word)}"` : "");
  // The object's angle turns the text about its point, counter-clockwise on the map.
  const turned = obj.angle ? ` transform="rotate(${-obj.angle} ${p.x} ${-p.y})"` : "";
  const markup = `<text x="${p.x}" y="${baseline}" fill="${colorRgb(map, symbol.fontColor)}" font-family="${escapeXml(symbol.fontName || "sans-serif")}" font-size="${fontSize}" font-weight="${symbol.bold ? "bold" : "normal"}" font-style="${symbol.italic ? "italic" : "normal"}" text-anchor="${anchor}"${spacing}${turned}>${tspans}</text>`;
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
