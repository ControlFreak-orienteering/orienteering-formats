/**
 * Renderer for OpenOrienteering Mapper files (.omap / .xmap).
 *
 * The format is XML: a color table, a symbol set, and the objects that
 * reference them. Point, line (incl. borders, dashes fitted to the dash
 * points and the symbols along the line, such as a cliff's tags), area
 * (incl. holes, hatch and point-pattern fills) and text symbols are drawn.
 *
 * Every measure in the file — coordinates, line widths, font sizes — is
 * in 1/1000 mm on the printed map, and those units are also the SVG's
 * user units, so no scaling happens anywhere below.
 */

import { cmykToRgb } from "./ocad/colors.js";
import { escapeXml } from "./ocad/render-svg.js";
import {
  projectionForEpsg,
  projectionFromProj4,
  utmProjection,
  type MapGeoreference,
  type TransverseMercator,
} from "./georeference.js";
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
  type DashLayout,
  type DashPattern,
  type PathPoint,
  type Track,
} from "./line-layout.js";

/**
 * Unlike OCAD (and unlike SVG's own convention of naming the top-left
 * corner first), OpenOrienteering Mapper's Y axis already points *down*:
 * a map coordinate is a screen coordinate. Nothing here negates Y — doing
 * so is exactly what turns the map upside down.
 */
export type Pt = {
  x: number;
  y: number;
  /** This vertex starts a cubic Bezier; the next two are its control points. */
  curveStart: boolean;
  /** This vertex closes its sub-path (it repeats the sub-path's first vertex). */
  closePoint: boolean;
  /** This vertex ends its sub-path; the next one starts a new one (an area's hole). */
  holePoint: boolean;
  /** A dash is centred on this vertex, and the line's dash symbol stands here. Absent = no. */
  dashPoint?: boolean;
};

/** A colour of the map's colour table, as the renderer uses it. */
export type OmapColor = {
  name: string;
  rgb: string;
  opacity: number;
  /** Paint order; 0 is the frontmost color. See `Renderer.markup`. */
  order: number;
};

type Border = {
  color: number;
  width: number;
  shift: number;
  dashed: boolean;
  dashLength: number;
  breakLength: number;
};

type LineDef = {
  color: number;
  width: number;
  dashed: boolean;
  dashLength: number;
  breakLength: number;
  dashesInGroup: number;
  inGroupBreakLength: number;
  capStyle: number;
  joinStyle: number;
  /** The first and last dash are half as long as the others. */
  halfOuterDashes: boolean;
  /** How far from its first and last point the line starts and stops; the length of pointed ends. */
  startOffset: number;
  endOffset: number;
  borders: Border[];
  /** A point symbol repeated along the line, e.g. a cliff's tags. */
  midSymbol?: PointDef;
  /** How many stand together, and how far apart. */
  midSymbolsPerSpot: number;
  midSymbolDistance: number;
  /** On a dashed line: 0 = on each dash, 1 = on each group of dashes, 2 = in each gap. */
  midSymbolPlacement: number;
  /** On a solid line: between the symbols, and from the line's ends to the outermost ones. */
  segmentLength: number;
  endLength: number;
  /** Also on a line too short for the spacing. */
  showAtLeastOneSymbol: boolean;
  /** A point symbol at each dash point, e.g. a power line's pylons. */
  dashSymbol?: PointDef;
  suppressDashSymbolAtEnds: boolean;
  scaleDashSymbol: boolean;
  /** A point symbol drawn at the line's start, turned to point along it. */
  startSymbol?: PointDef;
  /** A point symbol drawn at the line's end, turned to point along it. */
  endSymbol?: PointDef;
};

type PointDef = {
  /** Turns with the line or the object it belongs to. */
  rotatable: boolean;
  innerRadius: number;
  innerColor: number;
  outerWidth: number;
  outerColor: number;
  elements: { symbol: Symbol_; points: Pt[] }[];
};

type AreaPattern =
  | {
      kind: "hatch";
      angle: number;
      spacing: number;
      color: number;
      width: number;
    }
  | {
      kind: "points";
      angle: number;
      spacing: number;
      distance: number;
      point: PointDef;
    };

type TextDef = {
  family: string;
  size: number;
  bold: boolean;
  italic: boolean;
  color: number;
  lineSpacing: number;
};

/** `Symbol` is taken by the built-in type, hence the trailing underscore. */
type Symbol_ =
  | { kind: "point"; hidden: boolean; point: PointDef }
  | { kind: "line"; hidden: boolean; line: LineDef }
  | {
      kind: "area";
      hidden: boolean;
      innerColor: number;
      patterns: AreaPattern[];
      id: number;
    }
  | { kind: "text"; hidden: boolean; text: TextDef }
  | { kind: "combined"; hidden: boolean; parts: (Symbol_ | number)[] }
  | { kind: "unknown"; hidden: boolean };

/** One drawn shape, tagged with the paint order of the color it uses. */
type DrawOp = { order: number; markup: string };

const NO_COLOR = -1;

/* -------------------------------------------------------------------- */
/* Reading                                                               */
/* -------------------------------------------------------------------- */

/**
 * Direct children with the given tag name. A subtree search would be
 * wrong here: a combined symbol holds whole nested `<symbol>` elements
 * and an area pattern holds a nested point symbol, so `querySelector`
 * happily returns the inner definition of a *different* symbol as if it
 * were this one's.
 *
 * Elements are matched on `localName`, and the tree is walked through
 * `childNodes`, so the same code works on a browser `Document` and on the
 * bare XML documents the tests parse (with @xmldom/xmldom).
 */
export function childrenByTag(el: Element, name: string): Element[] {
  return Array.from(el.childNodes).filter(
    (n): n is Element => n.nodeType === 1 && (n as Element).localName === name,
  );
}

/** The first direct child with the given tag name, see `childrenByTag`. */
export function childByTag(el: Element, name: string): Element | null {
  return childrenByTag(el, name)[0] ?? null;
}

/**
 * Every element with the given tag name, wherever it sits. The file wraps
 * its sections in `<barrier>` elements marking the format version they
 * need, so `<symbols>`, `<parts>` and the rest are not children of
 * `<map>` at a fixed depth. Matches are not descended into.
 */
export function findByTag(root: Element | Document, name: string): Element[] {
  const found: Element[] = [];
  const walk = (node: Element | Document): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (el.localName === name) found.push(el);
      else walk(el);
    }
  };
  walk(root);
  return found;
}

/** A numeric attribute, or `fallback` when it is missing or not a finite number. */
export function num(el: Element | null, attr: string, fallback = 0): number {
  const raw = el?.getAttribute(attr);
  if (raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * The color on screen.
 *
 * A color is defined either in CMYK or in RGB, and `<rgb method>` says
 * which: `cmyk` means the RGB values are just Mapper's own conversion of
 * the CMYK ones, and are thrown away here in favour of `cmykToRgb`, the
 * print-like conversion the OCAD reader uses — otherwise the same map
 * would come out in flat, neon colors as an .omap and in printed ones as
 * an .ocd. Any other method means somebody chose those RGB values, and
 * then they are the color.
 */
function colorRgb(el: Element): string {
  const rgbEl = childByTag(el, "rgb");
  if (rgbEl && rgbEl.getAttribute("method") !== "cmyk") {
    const to = (attr: string) => Math.round(num(rgbEl, attr) * 255);
    return `rgb(${to("r")}, ${to("g")}, ${to("b")})`;
  }
  // The file's CMYK values run 0–1; `cmykToRgb` wants percentages.
  const [r, g, b] = cmykToRgb([
    num(el, "c") * 100,
    num(el, "m") * 100,
    num(el, "y") * 100,
    num(el, "k") * 100,
  ]);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * The color table, keyed by the number symbols refer to it by.
 *
 * That number is the color's `priority` attribute — *not* `number`, which
 * the format does not use. Reading the wrong attribute leaves every
 * lookup empty, and the whole map comes out unpainted.
 */
export function parseColors(doc: Document): Map<number, OmapColor> {
  const colors = new Map<number, OmapColor>();
  const table = findByTag(doc, "colors").flatMap((el) =>
    childrenByTag(el, "color"),
  );
  table.forEach((el, index) => {
    const declared = num(el, "priority", Number.NaN);
    const order = Number.isFinite(declared) ? declared : index;
    colors.set(order, {
      name: el.getAttribute("name") ?? "",
      rgb: colorRgb(el),
      opacity: num(el, "opacity", 1),
      order,
    });
  });
  return colors;
}

/** The points of a `<coords>` element: "x y flags;" for each point. */
export function parseCoords(el: Element | null): Pt[] {
  const text = el?.textContent;
  if (!text) return [];
  const pts: Pt[] = [];
  for (const part of text.split(";")) {
    const nums = part.trim().split(/\s+/).map(Number);
    if (
      nums.length < 2 ||
      !Number.isFinite(nums[0]!) ||
      !Number.isFinite(nums[1]!)
    )
      continue;
    const flags = nums[2] ?? 0;
    pts.push({
      x: nums[0]!,
      y: nums[1]!,
      curveStart: (flags & 1) !== 0,
      closePoint: (flags & 2) !== 0,
      holePoint: (flags & 16) !== 0,
      ...(flags & DASH_POINT ? { dashPoint: true } : {}),
    });
  }
  return pts;
}

function parseLine(el: Element): LineDef {
  // Until file format 7 the pointed ends' length had an attribute of its own.
  const oldCap =
    num(el, "cap_style") === POINTED_CAP ? num(el, "pointed_cap_length") : 0;
  const newOffsets =
    el.getAttribute("start_offset") !== null ||
    el.getAttribute("end_offset") !== null;
  return {
    color: num(el, "color", NO_COLOR),
    width: num(el, "line_width"),
    dashed: el.getAttribute("dashed") === "true",
    dashLength: num(el, "dash_length"),
    breakLength: num(el, "break_length"),
    dashesInGroup: num(el, "dashes_in_group", 1),
    inGroupBreakLength: num(el, "in_group_break_length"),
    capStyle: num(el, "cap_style"),
    joinStyle: num(el, "join_style"),
    halfOuterDashes: el.getAttribute("half_outer_dashes") === "true",
    startOffset: Math.max(0, newOffsets ? num(el, "start_offset") : oldCap),
    endOffset: Math.max(0, newOffsets ? num(el, "end_offset") : oldCap),
    midSymbolsPerSpot: num(el, "mid_symbols_per_spot", 1),
    midSymbolDistance: num(el, "mid_symbol_distance"),
    midSymbolPlacement: num(el, "mid_symbol_placement"),
    segmentLength: num(el, "segment_length"),
    endLength: num(el, "end_length"),
    showAtLeastOneSymbol:
      el.getAttribute("show_at_least_one_symbol") === "true",
    suppressDashSymbolAtEnds:
      el.getAttribute("suppress_dash_symbol_at_ends") === "true",
    scaleDashSymbol: el.getAttribute("scale_dash_symbol") !== "false",
    borders: childrenByTag(el, "borders").flatMap((bs) =>
      childrenByTag(bs, "border").map((b) => ({
        color: num(b, "color", NO_COLOR),
        width: num(b, "width"),
        shift: num(b, "shift"),
        dashed: b.getAttribute("dashed") === "true",
        dashLength: num(b, "dash_length"),
        breakLength: num(b, "break_length"),
      })),
    ),
    ...lineSymbol(el, "start_symbol", "startSymbol"),
    ...lineSymbol(el, "mid_symbol", "midSymbol"),
    ...lineSymbol(el, "end_symbol", "endSymbol"),
    ...lineSymbol(el, "dash_symbol", "dashSymbol"),
  };
}

/** One of the point symbols a line draws along itself (`<mid_symbol>` etc.), when it has it. */
function lineSymbol<
  K extends "startSymbol" | "midSymbol" | "endSymbol" | "dashSymbol",
>(
  el: Element,
  tag: string,
  key: K,
): Partial<Record<K, PointDef>> {
  const wrapper = childByTag(el, tag);
  const point =
    wrapper &&
    childByTag(childByTag(wrapper, "symbol") ?? wrapper, "point_symbol");
  return point
    ? ({ [key]: parsePoint(point) } as Partial<Record<K, PointDef>>)
    : {};
}

function parsePoint(el: Element): PointDef {
  const elements = childrenByTag(el, "element").flatMap((elementEl) => {
    const symEl = childByTag(elementEl, "symbol");
    const objEl = childByTag(elementEl, "object");
    if (!symEl || !objEl) return [];
    return [
      {
        symbol: parseSymbol(symEl),
        points: parseCoords(childByTag(objEl, "coords")),
      },
    ];
  });
  return {
    rotatable: el.getAttribute("rotatable") === "true",
    innerRadius: num(el, "inner_radius"),
    innerColor: num(el, "inner_color", NO_COLOR),
    outerWidth: num(el, "outer_width"),
    outerColor: num(el, "outer_color", NO_COLOR),
    elements,
  };
}

function parseAreaPatterns(el: Element): AreaPattern[] {
  return childrenByTag(el, "pattern").flatMap((p): AreaPattern[] => {
    const angle = num(p, "angle");
    const spacing = num(p, "line_spacing");
    if (spacing <= 0) return [];
    if (num(p, "type") === 1) {
      return [
        {
          kind: "hatch",
          angle,
          spacing,
          color: num(p, "color", NO_COLOR),
          width: num(p, "line_width"),
        },
      ];
    }
    const pointEl = childByTag(p, "symbol");
    const def = pointEl && childByTag(pointEl, "point_symbol");
    if (!def) return [];
    return [
      {
        kind: "points",
        angle,
        spacing,
        distance: Math.max(1, num(p, "point_distance", spacing)),
        point: parsePoint(def),
      },
    ];
  });
}

/** Running counter behind the `id` of every generated `<pattern>` fill. */
let patternSeq = 0;

function parseSymbol(el: Element): Symbol_ {
  const hidden = el.getAttribute("is_hidden") === "true";

  const point = childByTag(el, "point_symbol");
  if (point) return { kind: "point", hidden, point: parsePoint(point) };

  const line = childByTag(el, "line_symbol");
  if (line) return { kind: "line", hidden, line: parseLine(line) };

  const area = childByTag(el, "area_symbol");
  if (area) {
    return {
      kind: "area",
      hidden,
      innerColor: num(area, "inner_color", NO_COLOR),
      patterns: parseAreaPatterns(area),
      id: patternSeq++,
    };
  }

  const text = childByTag(el, "text_symbol");
  if (text) {
    const font = childByTag(text, "font");
    const body = childByTag(text, "text");
    return {
      kind: "text",
      hidden,
      text: {
        family: font?.getAttribute("family") ?? "sans-serif",
        size: num(font, "size"),
        bold: font?.getAttribute("bold") === "true",
        italic: font?.getAttribute("italic") === "true",
        color: num(body, "color", NO_COLOR),
        lineSpacing: num(body, "line_spacing", 1) || 1,
      },
    };
  }

  const combined = childByTag(el, "combined_symbol");
  if (combined) {
    const parts = childrenByTag(combined, "part").map(
      (partEl): Symbol_ | number => {
        // A part is either spelled out inline ("private") or a reference to
        // another symbol in the map's own symbol set, resolved at drawing
        // time since it may point forwards.
        const inline = childByTag(partEl, "symbol");
        return inline ? parseSymbol(inline) : num(partEl, "symbol", -1);
      },
    );
    return { kind: "combined", hidden, parts };
  }

  return { kind: "unknown", hidden };
}

/* -------------------------------------------------------------------- */
/* Drawing                                                               */
/* -------------------------------------------------------------------- */

class Renderer {
  /** `<pattern>` fills, keyed by id: one per area symbol, not per object. */
  private readonly defs = new Map<string, { markup: string; order: number }>();
  /**
   * A point symbol's graphics, keyed by the element they came from.
   * The geometry is the same every time the symbol is used; only the
   * `<g transform>` that puts it on the map differs.
   */
  private readonly elementCache = new WeakMap<object, DrawOp[]>();
  private readonly ops: DrawOp[] = [];

  constructor(
    private readonly colors: Map<number, OmapColor>,
    private readonly symbols: Symbol_[],
  ) {}

  private color(n: number): string {
    return this.colors.get(n)?.rgb ?? "rgb(0, 0, 0)";
  }

  private order(n: number): number {
    return this.colors.get(n)?.order ?? 0;
  }

  private opacity(n: number): number {
    return this.colors.get(n)?.opacity ?? 1;
  }

  private push(colorNumber: number, markup: string): void {
    if (!markup) return;
    this.ops.push({ order: this.order(colorNumber), markup });
  }

  /** Paint attributes shared by every shape drawn in a given color. */
  private paint(colorNumber: number, kind: "fill" | "stroke"): string {
    const opacity = this.opacity(colorNumber);
    return opacity < 1 ? ` ${kind}-opacity="${opacity}"` : "";
  }

  private strokePath(
    d: string,
    colorNumber: number,
    width: number,
    capStyle: number,
    joinStyle: number,
  ): void {
    if (!d || width <= 0 || colorNumber === NO_COLOR) return;
    const cap = ["butt", "round", "square", "butt"][capStyle] ?? "round";
    const join = ["bevel", "miter", "round"][joinStyle] ?? "round";
    this.push(
      colorNumber,
      `<path d="${d}" fill="none" stroke="${this.color(colorNumber)}" stroke-width="${width}"` +
        ` stroke-linecap="${cap}" stroke-linejoin="${join}"${this.paint(colorNumber, "stroke")} />`,
    );
  }

  private fillPath(d: string, colorNumber: number): void {
    if (!d || colorNumber === NO_COLOR) return;
    this.push(
      colorNumber,
      `<path d="${d}" fill="${this.color(colorNumber)}" fill-rule="evenodd"${this.paint(colorNumber, "fill")} />`,
    );
  }

  /** Draws one object's geometry with one symbol. */
  private drawWith(symbol: Symbol_, points: Pt[], object: MapObject): void {
    switch (symbol.kind) {
      case "line":
        this.drawLine(symbol.line, points);
        break;
      case "area":
        this.drawArea(symbol, points);
        break;
      case "point":
        this.drawPoint(symbol.point, points[0], object.rotation);
        break;
      case "text":
        this.drawText(symbol.text, points[0], object);
        break;
      case "combined":
        for (const part of symbol.parts) {
          const resolved = typeof part === "number" ? this.symbols[part] : part;
          if (resolved) this.drawWith(resolved, points, object);
        }
        break;
      case "unknown":
        break;
    }
  }

  private drawLine(line: LineDef, points: Pt[]): void {
    if (points.length < 2) return;
    const tracks = lineTracks(points);
    const pattern = dashPattern(line);
    const layouts = new Map<Track, DashLayout>();
    const pointed = line.capStyle === POINTED_CAP;

    const pieces: LinePiece[] = [];
    for (const track of tracks) {
      let from = 0;
      let to = track.length;
      if (!track.closed && line.startOffset + line.endOffset > 0) {
        const { startOffset, endOffset } = line;
        const scale = Math.min(1, track.length / (startOffset + endOffset));
        from = startOffset * scale;
        to = track.length - endOffset * scale;
        if (pointed) {
          const ends = [
            pointedEnd(track, 0, from, line.width, "from"),
            pointedEnd(track, to, track.length, line.width, "to"),
          ];
          this.fillPath(
            ends
              .map((end) => svgPath(end, 1, true))
              .filter(Boolean)
              .join(" "),
            line.color,
          );
        }
      }
      if (pattern) {
        const layout = layDashes(track, pattern, from, to);
        layouts.set(track, layout);
        for (const run of layout.runs)
          pieces.push({ points: runPath(track, run), closed: false });
      } else if (to - from > 1e-6) {
        pieces.push({
          points: slice(track, from, to),
          closed: track.closed,
        });
      }
    }

    // Border lines run alongside the main line, one on each side. A
    // single `<border>` describes both sides; two describe them
    // separately (left first). As in Mapper, a border's shift is counted
    // from the main line's edge, half its width out from the middle.
    const sides: { border: Border; sign: number }[] =
      line.borders.length === 1
        ? [
            { border: line.borders[0]!, sign: -1 },
            { border: line.borders[0]!, sign: 1 },
          ]
        : line.borders.map((border, i) => ({ border, sign: i === 0 ? -1 : 1 }));

    for (const { border, sign } of sides) {
      if (border.width <= 0) continue;
      // A border can have dashes of its own; otherwise it follows the line's.
      const dashes: DashPattern | null =
        border.dashed && border.dashLength > 0 && border.breakLength > 0
          ? {
              unit: { dashes: [border.dashLength], gaps: [] },
              gap: border.breakLength,
              centreClosure: true,
            }
          : null;
      const own = dashes
        ? tracks.flatMap((track) =>
            layDashes(track, dashes).runs.map((run) => ({
              points: runPath(track, run),
              closed: false,
            })),
          )
        : pieces;
      const shift = sign * (line.width / 2 + border.shift);
      this.strokePath(
        own
          .map((p) =>
            svgPath(shiftPath(p.points, shift, p.closed), 1, p.closed),
          )
          .join(" "),
        border.color,
        border.width,
        FLAT_CAP,
        line.joinStyle === ROUND_JOIN ? ROUND_JOIN : MITER_JOIN,
      );
    }

    this.strokePath(
      pieces.map((p) => svgPath(p.points, 1, p.closed)).join(" "),
      line.color,
      line.width,
      line.capStyle,
      pointed ? ROUND_JOIN : line.joinStyle,
    );

    this.drawSymbolsAlong(line, tracks, layouts);

    // The start and end symbols (a tunnel's splayed ends, a bridge's ticks),
    // turned like Mapper turns them: their X axis along the line, pointing
    // the way it runs. `drawPoint` takes the turn anticlockwise on screen.
    const first = points[0];
    const last = points[points.length - 1];
    const next = points.find(
      (p) => first && (p.x !== first.x || p.y !== first.y),
    );
    const before = [...points]
      .reverse()
      .find((p) => last && (p.x !== last.x || p.y !== last.y));
    if (line.startSymbol && first && next) {
      this.drawPoint(
        line.startSymbol,
        first,
        line.startSymbol.rotatable
          ? -Math.atan2(next.y - first.y, next.x - first.x)
          : 0,
      );
    }
    if (line.endSymbol && last && before) {
      this.drawPoint(
        line.endSymbol,
        last,
        line.endSymbol.rotatable
          ? -Math.atan2(last.y - before.y, last.x - before.x)
          : 0,
      );
    }
  }

  /** The point symbols along a line: its mid symbols and the ones at its dash points. */
  private drawSymbolsAlong(
    line: LineDef,
    tracks: Track[],
    layouts: Map<Track, DashLayout>,
  ): void {
    const mid = line.midSymbol;
    if (mid && line.midSymbolsPerSpot > 0) {
      const places: PlacedSymbol[] = [];
      const distance = line.midSymbolDistance;
      const spread = (line.midSymbolsPerSpot - 1) * distance;
      for (const track of tracks) {
        const layout = layouts.get(track);
        let centres: number[];
        if (layout) {
          centres =
            [layout.dashCentres, layout.unitCentres, layout.gapCentres][
              line.midSymbolPlacement
            ] ?? [];
          if (!centres.length && line.showAtLeastOneSymbol)
            centres = [track.length / 2];
        } else if (line.segmentLength > 0) {
          const ends = track.closed ? 0 : 1;
          centres = laySymbols(
            track,
            line.segmentLength,
            line.endLength,
            spread,
            line.showAtLeastOneSymbol,
            ends * line.startOffset,
            track.length - ends * line.endOffset,
          );
        } else continue;
        const at = grouped(
          centres,
          line.midSymbolsPerSpot,
          distance,
          track.length,
        );
        for (const s of at) places.push({ ...placeAt(track, s), scale: 1 });
      }
      this.drawPoints(mid, places);
    }

    const dash = line.dashSymbol;
    if (dash) {
      const places: PlacedSymbol[] = [];
      for (const track of tracks) {
        for (const { at } of track.marks)
          places.push(
            bisector(track, at, at, line.scaleDashSymbol),
          );
        if (track.closed) {
          if (track.startMark || track.endMark)
            places.push(
              bisector(track, track.length, 0, line.scaleDashSymbol),
            );
        } else if (!line.suppressDashSymbolAtEnds) {
          if (track.startMark)
            places.push({ ...placeAt(track, 0), scale: 1 });
          if (track.endMark)
            places.push({ ...placeAt(track, track.length), scale: 1 });
        }
      }
      this.drawPoints(dash, places);
    }
  }

  /**
   * The same point symbol at many places. A long cliff has hundreds of tags,
   * so simple graphics are gathered into one path per stroke or colour
   * instead of an SVG element each.
   */
  private drawPoints(point: PointDef, places: PlacedSymbol[]): void {
    if (!places.length) return;
    const simple = point.elements.every(
      ({ symbol }) =>
        (symbol.kind === "line" && isPlainLine(symbol.line)) ||
        (symbol.kind === "area" && symbol.patterns.length === 0),
    );
    const turn = (p: PlacedSymbol) => (point.rotatable ? p.angle : 0);
    if (!simple) {
      for (const p of places) this.drawPoint(point, p, -turn(p), p.scale);
      return;
    }
    const strokes = (
      pts: Pt[],
      color: number,
      width: number,
      cap: number,
      join: number,
    ) => {
      // The scale changes the stroke's width too, so each scale is its own path.
      const byScale = new Map<number, string[]>();
      for (const p of places) {
        const list = byScale.get(p.scale) ?? [];
        list.push(pathData(placed(pts, p, turn(p)), false));
        byScale.set(p.scale, list);
      }
      for (const [scale, d] of byScale)
        this.strokePath(d.join(" "), color, width * scale, cap, join);
    };
    const { innerRadius, innerColor, outerWidth, outerColor } = point;
    if (innerRadius > 0 && innerColor !== NO_COLOR) {
      const d = places
        .map((p) =>
          pathData(placed(circlePoints(innerRadius), p, 0), true),
        )
        .join(" ");
      this.push(
        innerColor,
        `<path d="${d}" fill="${this.color(innerColor)}"${this.paint(innerColor, "fill")} />`,
      );
    }
    if (outerWidth > 0)
      strokes(
        circlePoints(innerRadius + outerWidth / 2),
        outerColor,
        outerWidth,
        FLAT_CAP,
        ROUND_JOIN,
      );
    for (const { symbol, points } of point.elements) {
      if (symbol.kind === "line") {
        const { color, width, capStyle, joinStyle } = symbol.line;
        strokes(points, color, width, capStyle, joinStyle);
      } else if (symbol.kind === "area") {
        this.fillPath(
          places
            .map((p) => pathData(placed(points, p, turn(p)), true))
            .join(" "),
          symbol.innerColor,
        );
      }
    }
  }

  private drawArea(symbol: Symbol_ & { kind: "area" }, points: Pt[]): void {
    const d = pathData(points, true);
    if (!d) return;

    this.fillPath(d, symbol.innerColor);

    // A fill and its patterns layer rather than being alternatives (a
    // pale green wash under a marsh's blue dashes, say), and each one
    // enters the paint order at its own color's place, not necessarily
    // together with the fill.
    symbol.patterns.forEach((pattern, i) => {
      const def = this.patternDef(`omap-pattern-${symbol.id}-${i}`, pattern);
      if (!def) return;
      this.ops.push({
        order: def.order,
        markup: `<path d="${d}" fill="url(#${def.id})" fill-rule="evenodd" />`,
      });
    });
  }

  /**
   * The `<pattern>` fill for one of an area symbol's patterns, defined
   * once however many objects use the symbol. Returns the id to paint
   * with and the paint order the fill belongs at.
   */
  private patternDef(
    id: string,
    pattern: AreaPattern,
  ): { id: string; order: number } | null {
    const known = this.defs.get(id);
    if (known) return { id, order: known.order };

    const transform = ` patternTransform="rotate(${-degrees(pattern.angle)})"`;
    if (pattern.kind === "hatch") {
      if (pattern.color === NO_COLOR || pattern.width <= 0) return null;
      // The tile is one stripe: as wide as it is tall, since a stripe
      // spanning the full width tiles seamlessly along its own direction.
      const markup =
        `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${pattern.spacing}" height="${pattern.spacing}"${transform}>` +
        `<rect x="0" y="0" width="${pattern.spacing}" height="${pattern.width}" fill="${this.color(pattern.color)}"${this.paint(pattern.color, "fill")} /></pattern>`;
      const order = this.order(pattern.color);
      this.defs.set(id, { markup, order });
      return { id, order };
    }

    // A tile holding one copy of the pattern's point symbol. Its elements
    // can be several colors, so the tile as a whole sorts at the
    // frontmost of them: these are small repeated marks (the dots of a
    // marsh, the stones of scree) meant to sit on top of the plain colors
    // beneath.
    const tile = new Renderer(this.colors, this.symbols);
    tile.drawPoint(
      pattern.point,
      { x: pattern.distance / 2, y: pattern.spacing / 2 },
      0,
    );
    if (tile.ops.length === 0) return null;
    const markup =
      `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${pattern.distance}" height="${pattern.spacing}"${transform}>` +
      `${tile.ops.map((op) => op.markup).join("")}</pattern>`;
    const order = Math.min(...tile.ops.map((op) => op.order));
    this.defs.set(id, { markup, order });
    return { id, order };
  }

  /**
   * A point symbol: an optional filled disc and ring, plus any number of
   * graphic elements given as little objects in the symbol's own
   * coordinates, centred on the origin.
   *
   * `rotation` is in radians and turns counter-clockwise on screen, so it
   * is negated for SVG's `rotate()`, which turns the other way.
   */
  private drawPoint(
    point: PointDef,
    at: { x: number; y: number } | undefined,
    rotation: number,
    scale = 1,
  ) {
    if (!at) return;
    const { x, y } = at;

    if (point.innerColor !== NO_COLOR && point.innerRadius > 0) {
      this.push(
        point.innerColor,
        `<circle cx="${x}" cy="${y}" r="${point.innerRadius * scale}" fill="${this.color(point.innerColor)}"${this.paint(point.innerColor, "fill")} />`,
      );
    }
    if (point.outerColor !== NO_COLOR && point.outerWidth > 0) {
      const r = (point.innerRadius + point.outerWidth / 2) * scale;
      this.push(
        point.outerColor,
        `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${this.color(point.outerColor)}" stroke-width="${point.outerWidth * scale}"${this.paint(point.outerColor, "stroke")} />`,
      );
    }
    if (point.elements.length === 0) return;

    // The elements are drawn about the origin and then moved into place
    // as a group. Each element keeps its own color's paint order — a
    // two-tone symbol must not sort as a single unit under whichever
    // color its first element happened to use.
    const transform = ` transform="translate(${x}, ${y})${rotation ? ` rotate(${-degrees(rotation)})` : ""}${scale === 1 ? "" : ` scale(${Math.round(scale * 1e4) / 1e4})`}"`;
    for (const element of point.elements) {
      for (const op of this.elementOps(element)) {
        this.ops.push({
          order: op.order,
          markup: `<g${transform}>${op.markup}</g>`,
        });
      }
    }
  }

  /** A point symbol element's own graphics, drawn about the origin. */
  private elementOps(element: { symbol: Symbol_; points: Pt[] }): DrawOp[] {
    const cached = this.elementCache.get(element);
    if (cached) return cached;

    const inner = new Renderer(this.colors, this.symbols);
    inner.drawWith(element.symbol, element.points, PLACEHOLDER_OBJECT);
    for (const [id, def] of inner.defs) this.defs.set(id, def);
    this.elementCache.set(element, inner.ops);
    return inner.ops;
  }

  private drawText(text: TextDef, at: Pt | undefined, object: MapObject): void {
    if (!at || !object.text || text.color === NO_COLOR || text.size <= 0)
      return;
    const anchor = ["start", "middle", "end"][object.hAlign] ?? "start";
    // 0 is the font's own baseline, which is what SVG's default does.
    const baseline =
      ["", "text-before-edge", "central", "text-after-edge"][object.vAlign] ??
      "";
    const lineHeight = text.size * text.lineSpacing;
    const tspans = object.text
      .split("\n")
      .map(
        (line, i) =>
          `<tspan x="${at.x}" y="${at.y + i * lineHeight}">${escapeXml(line)}</tspan>`,
      )
      .join("");
    const transform = object.rotation
      ? ` transform="rotate(${-degrees(object.rotation)}, ${at.x}, ${at.y})"`
      : "";
    this.push(
      text.color,
      `<text x="${at.x}" y="${at.y}" fill="${this.color(text.color)}"` +
        ` font-family="${escapeXml(text.family)}" font-size="${text.size}"` +
        `${text.bold ? ` font-weight="bold"` : ""}${text.italic ? ` font-style="italic"` : ""}` +
        ` text-anchor="${anchor}"${baseline ? ` dominant-baseline="${baseline}"` : ""}` +
        `${transform}${this.paint(text.color, "fill")}>${tspans}</text>`,
    );
  }

  draw(object: MapObject): void {
    const symbol = this.symbols[object.symbol];
    if (!symbol || symbol.hidden) return;
    try {
      this.drawWith(symbol, object.points, object);
    } catch {
      // One malformed object must never cost us the rest of the map.
    }
  }

  /**
   * The finished markup, sorted into paint order.
   *
   * Colors are listed frontmost-first in the file (priority 0 is the
   * last color printed, not the first), and every shape is printed
   * strictly in that order regardless of which object it belongs to —
   * that is what keeps contours above the green and the green above the
   * yellow. SVG paints first-to-last, so the order sorts descending, and
   * the sort is stable, so same-color shapes keep the file's own order.
   */
  markup(): string {
    const body = [...this.ops].sort((a, b) => b.order - a.order);
    const defs = this.defs.size
      ? `<defs>${Array.from(this.defs.values(), (d) => d.markup).join("")}</defs>`
      : "";
    return defs + body.map((op) => op.markup).join("");
  }
}

type MapObject = {
  symbol: number;
  points: Pt[];
  rotation: number;
  text: string | null;
  hAlign: number;
  vAlign: number;
};

/** Stands in for the object when drawing a symbol's own inner graphics. */
const PLACEHOLDER_OBJECT: MapObject = {
  symbol: -1,
  points: [],
  rotation: 0,
  text: null,
  hAlign: 0,
  vAlign: 0,
};

/** Angles are stored in radians; SVG wants degrees, and four decimals of
 * a degree is a tenth of a millimetre a hundred metres away. */
const degrees = (radians: number) =>
  Math.round(((radians * 180) / Math.PI) * 1e4) / 1e4;

const POINTED_CAP = 3;
const FLAT_CAP = 0;
const MITER_JOIN = 1;
const ROUND_JOIN = 2;

/** A dash point: a dash is centred on it, and the line's dash symbol stands there. */
const DASH_POINT = 32;

/** A piece of a line to draw: a dash, or the whole line. */
type LinePiece = { points: PathPoint[]; closed: boolean };

/** Where a line's point symbol goes, how it is turned (clockwise on screen) and its size. */
type PlacedSymbol = { x: number; y: number; angle: number; scale: number };

/**
 * The dash pattern of a line, or null when it is not dashed.
 *
 * A dashed line repeats groups of `dashesInGroup` dashes: dashes within a
 * group are separated by the short in-group break, groups by the longer
 * break.
 */
function dashPattern(line: LineDef): DashPattern | null {
  const { dashLength, breakLength: gap, inGroupBreakLength: inner } = line;
  if (!line.dashed || dashLength <= 0 || gap <= 0) return null;
  const n = inner > 0 ? Math.max(1, Math.floor(line.dashesInGroup)) : 1;
  const unit = (first: number, last: number) => {
    const dashes = new Array<number>(n).fill(dashLength);
    dashes[0]! *= first;
    if (n > 1) dashes[n - 1]! *= last;
    return { dashes, gaps: new Array<number>(n - 1).fill(inner) };
  };
  return {
    unit: unit(1, 1),
    gap,
    ...(line.halfOuterDashes
      ? { lineStart: unit(0.5, 1), lineEnd: unit(1, 0.5) }
      : {}),
    centreClosure: true,
  };
}

/** An object's points as measured lines, one per part (`holePoint` ends a part). */
function lineTracks(points: Pt[]): Track[] {
  const tracks: Track[] = [];
  let from = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (!p.holePoint && i < points.length - 1) continue;
    const part = points.slice(from, i + 1);
    from = i + 1;
    if (part.length < 2) continue;
    const track = measure(
      part.map((q) => ({ x: q.x, y: q.y, ...(q.curveStart ? { curve: true } : {}) })),
      part.map((q) => (q.dashPoint ? "dash" : undefined)),
      p.closePoint,
    );
    if (track.length > 0) tracks.push(track);
  }
  return tracks;
}

/** A symbol at a bend: turned halfway between the directions in and out, and wider the sharper it is. */
function bisector(
  track: Track,
  into: number,
  out: number,
  scaled: boolean,
): PlacedSymbol {
  // Just short of the point and just past it.
  const step = Math.min(1, track.length / 1000);
  const at = placeAt(track, into);
  const a = placeAt(track, into - step).angle;
  const b = placeAt(track, out + step).angle;
  const x = Math.cos(a) + Math.cos(b);
  const y = Math.sin(a) + Math.sin(b);
  const size = Math.hypot(x, y);
  return {
    x: at.x,
    y: at.y,
    angle: size > 1e-6 ? Math.atan2(y, x) : a,
    scale: scaled ? Math.min(2, 2 / Math.max(size, 1e-6)) : 1,
  };
}

/** Whether a line is just a stroke, with nothing laid out along it. */
function isPlainLine(line: LineDef): boolean {
  return (
    !line.dashed &&
    !line.borders.length &&
    !line.midSymbol &&
    !line.dashSymbol &&
    !line.startSymbol &&
    !line.endSymbol &&
    line.startOffset + line.endOffset === 0
  );
}

/** A symbol's own points moved to their place on the map. */
function placed(points: Pt[], to: PlacedSymbol, angle: number): Pt[] {
  const cos = Math.cos(angle) * to.scale;
  const sin = Math.sin(angle) * to.scale;
  const short = (n: number) => Math.round(n * 100) / 100 + 0;
  return points.map((p) => ({
    ...p,
    x: short(to.x + p.x * cos - p.y * sin),
    y: short(to.y + p.x * sin + p.y * cos),
  }));
}

/** A circle about the origin as four curves. */
function circlePoints(r: number): Pt[] {
  const k = r * 0.5523;
  const corners: [number, number, boolean?][] = [
    [r, 0, true], [r, k], [k, r],
    [0, r, true], [-k, r], [-r, k],
    [-r, 0, true], [-r, -k], [-k, -r],
    [0, -r, true], [k, -r], [r, -k],
    [r, 0],
  ]; // prettier-ignore
  return corners.map(([x, y, curveStart], i) => ({
    x,
    y,
    curveStart: curveStart === true,
    closePoint: i === corners.length - 1,
    holePoint: false,
  }));
}

/**
 * Turns a flagged vertex list into an SVG path, following the curve and
 * sub-path flags: a `curveStart` vertex is followed by two control points
 * and the curve's end, a `holePoint` vertex ends its sub-path, and a
 * `closePoint` vertex closes it.
 */
function pathData(points: Pt[], closeSubPaths: boolean): string {
  if (points.length === 0) return "";
  const segments: string[] = [`M ${points[0]!.x} ${points[0]!.y}`];
  let closeThis = closeSubPaths;

  let i = 0;
  while (i < points.length) {
    const p = points[i]!;
    if (p.closePoint) closeThis = true;

    if (p.holePoint || i === points.length - 1) {
      if (closeThis) segments.push("Z");
      closeThis = closeSubPaths;
      i += 1;
      if (i < points.length) segments.push(`M ${points[i]!.x} ${points[i]!.y}`);
      continue;
    }

    if (p.curveStart && i + 3 < points.length) {
      const c1 = points[i + 1]!;
      const c2 = points[i + 2]!;
      const end = points[i + 3]!;
      segments.push(`C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}`);
      i += 3;
      continue;
    }

    const next = points[i + 1]!;
    segments.push(`L ${next.x} ${next.y}`);
    i += 1;
  }

  return segments.join(" ");
}

/* -------------------------------------------------------------------- */
/* Georeferencing                                                        */
/* -------------------------------------------------------------------- */

/**
 * The projection a `<projected_crs>` describes.
 *
 * Mapper writes the same thing in up to three ways, so all three are
 * tried. The PROJ.4 spec comes first because it is the only one that is
 * self-contained — a `+proj=tmerc` line carries every parameter and needs
 * no table of codes at all.
 */
function parseProjection(crs: Element): TransverseMercator | null {
  const spec = childByTag(crs, "spec")?.textContent?.trim();
  if (spec) {
    const fromSpec = projectionFromProj4(spec);
    if (fromSpec) return fromSpec;
  }

  const parameters = childrenByTag(crs, "parameter").map((p) =>
    (p.textContent ?? "").trim(),
  );
  const id = crs.getAttribute("id") ?? "";
  if (id === "EPSG") {
    const code = Number(parameters[0]);
    return Number.isFinite(code) ? projectionForEpsg(code) : null;
  }
  if (id === "UTM") {
    // Written as e.g. "33 N" or "33 S".
    const zone = Number(/\d+/.exec(parameters[0] ?? "")?.[0]);
    return Number.isFinite(zone)
      ? utmProjection(zone, /s/i.test(parameters[0] ?? ""))
      : null;
  }
  return null;
}

/**
 * The map's georeferencing, or `null` when the file has none we can use.
 *
 * `metersPerUnit` is the caller's, not the file's: the user may have
 * overridden the scale, and then that is the scale the map is being worked
 * in, so it has to be the one the offsets are measured with too.
 */
export function parseGeoreferencing(
  doc: Document,
  metersPerUnit: number,
): MapGeoreference | null {
  const geo = findByTag(doc, "georeferencing")[0];
  if (!geo) return null;
  const projectedCrs = childByTag(geo, "projected_crs");
  if (!projectedCrs) return null;
  const projection = parseProjection(projectedCrs);
  if (!projection) return null;

  const refPoint = childByTag(projectedCrs, "ref_point");
  if (!refPoint) return null;

  // The map coordinate the reference point sits at, in millimetres on paper:
  // Mapper writes it with `MapCoord::x()`, unlike the objects, which are in
  // native units of 1/1000 mm. Mapper leaves the element out when it is the
  // origin, which it nearly always is.
  const mapRef = childByTag(geo, "ref_point");
  const mapRefXmm = num(mapRef, "x");
  const mapRefYmm = num(mapRef, "y");
  const metersPerMm = metersPerUnit * 1000;

  // From the reference point back to the map's own origin. Map Y points
  // down, so a positive map Y is a step south.
  const east = -mapRefXmm * metersPerMm;
  const north = mapRefYmm * metersPerMm;
  const grivationDeg = num(geo, "grivation");
  const g = (grivationDeg * Math.PI) / 180;

  return {
    easting: num(refPoint, "x") + east * Math.cos(g) + north * Math.sin(g),
    northing: num(refPoint, "y") - east * Math.sin(g) + north * Math.cos(g),
    grivationDeg,
    projection,
  };
}

/* -------------------------------------------------------------------- */
/* Entry point                                                           */
/* -------------------------------------------------------------------- */

/**
 * The map's scale denominator, with a fallback of 1:15000 when the file gives
 * none or a nonsensical one (`scaleFromFile` is then false).
 */
export function parseScale(doc: Document): {
  scale: number;
  scaleFromFile: boolean;
} {
  const map = findByTag(doc, "map")[0] ?? doc.documentElement;
  const rawScale = num(
    findByTag(doc, "georeferencing")[0] ?? map,
    "scale",
    15000,
  );
  // Guard against missing or nonsensical scale values in the file.
  const scaleFromFile = rawScale >= 500 && rawScale <= 200000;
  return { scale: scaleFromFile ? rawScale : 15000, scaleFromFile };
}

export type OmapRender = {
  /** Inner SVG markup, without the enclosing `<svg>` tag. */
  innerMarkup: string;
  /** `viewBox` value matching the map's geometry, in 1/1000 mm units. */
  viewBox: string;
  scale: number;
  metersPerUnit: number;
  scaleFromFile: boolean;
  /** Where on earth the map sits, when the file says; see `georeference.ts`. */
  georef: MapGeoreference | null;
};

/**
 * Renders an already-parsed map document to an SVG fragment. Kept apart
 * from `omapToSvg` so it can be exercised without a DOM — it only ever
 * reads the document it is given.
 */
export function renderOmap(doc: Document): OmapRender {
  const colors = parseColors(doc);
  patternSeq = 0;
  const symbols = findByTag(doc, "symbols")
    .flatMap((el) => childrenByTag(el, "symbol"))
    .map(parseSymbol);

  const { scale, scaleFromFile } = parseScale(doc);
  // OpenOrienteering Mapper coordinates are in 1/1000 mm on the printed map.
  const metersPerUnit = scale / 1_000_000;

  const renderer = new Renderer(colors, symbols);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const objects of findByTag(doc, "objects")) {
    for (const el of childrenByTag(objects, "object")) {
      const points = parseCoords(childByTag(el, "coords"));
      if (points.length === 0) continue;
      for (const p of points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      renderer.draw({
        symbol: num(el, "symbol", -1),
        points,
        rotation: num(el, "rotation"),
        text: childByTag(el, "text")?.textContent ?? null,
        hAlign: num(el, "h_align"),
        vAlign: num(el, "v_align"),
      });
    }
  }

  const viewBox = Number.isFinite(minX)
    ? `${minX} ${minY} ${Math.max(1, maxX - minX)} ${Math.max(1, maxY - minY)}`
    : "0 0 1 1";

  return {
    innerMarkup: renderer.markup(),
    viewBox,
    scale,
    metersPerUnit,
    scaleFromFile,
    georef: parseGeoreferencing(doc, metersPerUnit),
  };
}
