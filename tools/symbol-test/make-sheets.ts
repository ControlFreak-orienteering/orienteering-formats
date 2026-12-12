/**
 * Makes the OCAD test sheets: every symbol in a map file, laid out so that each drawing
 * rule can be checked against OCAD's own export.
 *
 *   bun tools/symbol-test/make-sheets.ts <map with the symbols.ocd> <output folder> [name]
 *
 * The map must be in OCAD 12 or 2018 format. Beside each sheet a .json says what is where,
 * in 1/100 mm. Do not commit the sheets: the symbol sets belong to others.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Donor, writeOcad, type Pt, type PtFlags, type SheetObject, type SymbolRecord } from "./ocad-writer.ts";

const [source, folder, name = "tecken"] = process.argv.slice(2);
if (!source || !folder) throw new Error("usage: make-sheets.ts <map.ocd> <folder> [name]");
const donor = new Donor(new Uint8Array(readFileSync(source)));
mkdirSync(folder, { recursive: true });

const drawn = donor.symbols.filter((s) => s.otp >= 1 && s.otp <= 4);
const kind = (otp: number) => drawn.filter((s) => s.otp === otp);
const has = (num: number) => donor.symbols.some((s) => s.num === num);
const number = (num: number) => `${Math.floor(num / 1000)}.${num % 1000}`;

type Cell = { test: string; sym: number; box: [number, number, number, number] };

/** One sheet: its objects, and the registration marks and labels every sheet has. */
class Sheet {
  objects: SheetObject[] = [];
  cells: Cell[] = [];
  extra: SymbolRecord[] = [];
  readonly labelSym: number;
  readonly markSym: number;

  constructor(readonly id: string, readonly title: string) {
    // Labels and marks have symbols of their own, so that they look the same whatever the map has.
    const text = kind(4).find((s) => /arial/i.test(new TextDecoder().decode(s.bytes.slice(797, 828)))) ?? kind(4)[0]!;
    this.labelSym = 990_001;
    this.extra.push(text.copy(this.labelSym, "Etikett", 20).set(34, 40).set(36, 400).setByte(38, 0).set(44, 0));
    const solid = kind(3).find((s) => s.bytes[796 + 18] && !s.bytes[796 + 19] && !s.get(6) && !s.bytes[796 + 20] && isBlack(s.get(4)))!;
    this.markSym = 990_002;
    this.extra.push(solid.copy(this.markSym, "Passmarke", 0));
  }
  add(sym: number, otp: SheetObject["otp"], points: Pt[], more: Partial<SheetObject> = {}) {
    this.objects.push({ sym, otp, points, ...more });
  }
  text(sym: number, size: number, x: number, y: number, text: string, angle = 0) {
    const lines = text.split("\r\n");
    const h = size * 3.6;
    const w = Math.max(...lines.map((l) => l.length)) * h * 0.65;
    const turn = (dx: number, dy: number): Pt => {
      const a = (angle * Math.PI) / 180;
      return [x + dx * Math.cos(a) - dy * Math.sin(a), y + dx * Math.sin(a) + dy * Math.cos(a)];
    };
    const low = -h * 0.35 - (lines.length - 1) * h * 1.2;
    this.add(sym, 4, [[x, y], turn(0, low), turn(w, low), turn(w, h), turn(0, h)], { text, angle });
  }
  label(x: number, y: number, text: string) {
    this.text(this.labelSym, 4, x, y, text);
  }
  finish() {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const o of this.objects) for (const [x, y] of o.points) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    // Five marks, 4 mm squares: four corners, and one that tells which way is up.
    const [l, b, r, t] = [x0 - 1500, y0 - 1500, x1 + 1500, y1 + 1500];
    const marks: Pt[] = [[l, b], [r, b], [l, t], [r, t], [l + 1200, t]];
    for (const [x, y] of marks) this.add(this.markSym, 3, square(x - 200, y - 200, 400, 400));
    this.label(l + 2000, t - 100, this.title);
    const file = `${name}-${this.id}`;
    const bytes = writeOcad(donor, [...donor.symbols, ...this.extra], this.objects, `${file}.ocd`);
    writeFileSync(join(folder!, `${file}.ocd`), bytes);
    writeFileSync(join(folder!, `${file}.json`), JSON.stringify({ marks, cells: this.cells }));
    console.log(`${file}.ocd: ${this.objects.length} objects, ${this.cells.length} cells, ${Math.round((r - l + 400) / 100)} x ${Math.round((t - b + 400) / 100)} mm`);
  }
}

function isBlack(color: number) {
  const text = donor.strings.filter((s) => s.type === 9).map((s) => new TextDecoder().decode(s.bytes).split("\0")[0]!);
  const f = text.find((t) => t.split("\t").includes(`n${color}`))?.split("\t") ?? [];
  return f.includes("k100") && f.includes("c0") && f.includes("m0") && f.includes("y0");
}
const square = (x: number, y: number, w: number, h: number): Pt[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
const at = (x: number, y: number, points: Pt[]): Pt[] => points.map(([px, py, f]) => [px + x, py + y, f]);
const inner = (points: Pt[], f: PtFlags): Pt[] => points.map(([x, y, g], i) => (i === 0 || i === points.length - 1 ? [x, y, g] : [x, y, { ...g, ...f }]));
const b1: PtFlags = { bez1: true };
const b2: PtFlags = { bez2: true };
/** Right angles, an obtuse and a sharp corner. */
const ZIGZAG: Pt[] = [[0, 0], [500, 0], [500, 500], [1000, 700], [1250, 150], [1430, 780]];
const CURVE: Pt[] = [[0, 100], [300, 900, b1], [500, 900, b2], [650, 400], [800, -100, b1], [1150, -100, b2], [1300, 700]];
const K = 0.5523;
const circle = (x: number, y: number, r: number, hole = false): Pt[] => [
  [x + r, y, hole ? { hole: true } : undefined],
  [x + r, y + K * r, b1], [x + K * r, y + r, b2], [x, y + r],
  [x - K * r, y + r, b1], [x - r, y + K * r, b2], [x - r, y],
  [x - r, y - K * r, b1], [x - K * r, y - r, b2], [x, y - r],
  [x + K * r, y - r, b1], [x + r, y - K * r, b2], [x + r, y],
];

/** The strip every line symbol gets. Lengths in 1/100 mm, around where the dash rules turn. */
const SHORT = [60, 120, 200, 300, 450, 700];
const STRIP = { w: 12800, h: 1500 };
function lineStrip(s: Sheet, sym: number, x: number, y: number, title = number(sym)) {
  s.label(x, y + 1050, title);
  let dx = 0;
  for (const length of SHORT) {
    s.add(sym, 2, [[x + dx, y + 750], [x + dx + length, y + 750]]);
    dx += length + 260;
  }
  s.add(sym, 2, [[x, y + 420], [x + 3200, y + 420]]);
  // The other way round: tags on one side must change side.
  s.add(sym, 2, [[x + 3010, y + 90], [x, y + 90]]);
  s.add(sym, 2, at(x + 4100, y + 100, ZIGZAG));
  s.add(sym, 2, at(x + 5900, y + 100, inner(ZIGZAG, { corner: true })));
  s.add(sym, 2, at(x + 7700, y + 100, inner(ZIGZAG, { dash: true })));
  s.add(sym, 2, at(x + 9500, y + 200, CURVE));
  s.add(sym, 2, circle(x + 11600, y + 550, 440));
  s.cells.push({ test: "line", sym, box: [x - 100, y - 100, x + STRIP.w - 200, y + STRIP.h - 100] });
}

function areaCell(s: Sheet, sym: number, x: number, y: number, title = number(sym)) {
  s.label(x, y + 1330, title);
  // A hole, and one curved side.
  s.add(sym, 3, [[x, y], [x + 1200, y], [x + 1400, y + 400, b1], [x + 1000, y + 800, b2], [x + 1200, y + 1200], [x, y + 1200], [x, y], ...circle(x + 500, y + 600, 250, true)]);
  // Turned: patterns and hatching follow the object's angle.
  s.add(sym, 3, at(x + 1500, y, [[0, 0], [1200, 0], [1200, 1200], [0, 1200], [0, 0]]), { angle: 30 });
  // Two that share an edge, so the pattern's phase shows, off the whole millimetres.
  s.add(sym, 3, square(x + 2937, y + 13, 561, 1187));
  s.add(sym, 3, square(x + 3498, y + 13, 377, 1187));
  // Narrow and very small ones.
  s.add(sym, 3, [[x + 4050, y], [x + 4250, y + 1200], [x + 4130, y + 1200], [x + 4050, y]]);
  s.add(sym, 3, square(x + 4400, y, 100, 100));
  s.add(sym, 3, square(x + 4400, y + 300, 40, 40));
  s.add(sym, 3, square(x + 4400, y + 600, 200, 60));
  s.cells.push({ test: "area", sym, box: [x - 100, y - 100, x + 4700, y + 1300] });
}

// Sheet 1: points and areas.
{
  const s = new Sheet("1-punkter-ytor", "1 Punkter och ytor");
  let [x, y, row] = [0, 0, 0];
  for (const p of kind(1)) {
    const gap = Math.max(400, p.extent * 2 + 100);
    const w = Math.max(1600, gap * 3);
    const h = gap + 350;
    if (x + w > 37000) { x = 0; y -= row + 100; row = 0; }
    s.label(x, y, number(p.num));
    [0, 30, 200].forEach((angle, i) => s.add(p.num, 1, [[x + gap * (i + 0.5), y - 100 - gap / 2]], { angle }));
    s.cells.push({ test: "point", sym: p.num, box: [x, y - 100 - gap, x + gap * 3, y - 100] });
    x += w + 200;
    row = Math.max(row, h);
  }
  y -= row + 2000;
  kind(3).forEach((a, i) => areaCell(s, a.num, (i % 7) * 5300, y - Math.floor(i / 7) * 1750));
  s.finish();
}

// Sheet 2: lines.
{
  const s = new Sheet("2-linjer", "2 Linjer");
  kind(2).forEach((l, i) => lineStrip(s, l.num, (i % 3) * STRIP.w, -Math.floor(i / 3) * (STRIP.h + 100)));
  s.finish();
}

// Sheet 3: paint order, text and odd geometry.
{
  const s = new Sheet("3-ordning-text", "3 Ordning, text och udda geometri");
  const areas = kind(3), lines = kind(2), points = kind(1);
  // Every line over every area, and the points over several.
  areas.forEach((a, i) => {
    s.label(-900, -i * 400 - 250, number(a.num));
    s.add(a.num, 3, square(0, -i * 400 - 400, lines.length * 400, 400));
  });
  lines.forEach((l, i) => {
    s.label(i * 400, 150 + (i % 3) * 180, number(l.num));
    s.add(l.num, 2, [[i * 400 + 200, 0], [i * 400 + 200, -areas.length * 400]]);
  });
  points.forEach((p, i) => {
    for (let k = 0; k < 5; k++) s.add(p.num, 1, [[(i * 400 + k * 1100) % (lines.length * 400), -(((i * 7 + k * 11) % areas.length) * 400 + 200)]]);
  });
  s.cells.push({ test: "order", sym: 0, box: [0, -areas.length * 400, lines.length * 400, 0] });

  let y = -areas.length * 400 - 2500;
  kind(4).forEach((t, i) => {
    const size = t.get(34) / 10;
    const x = (i % 3) * 12500;
    if (i && i % 3 === 0) y -= 3300;
    s.label(x, y + 1500, number(t.num));
    s.text(t.num, size, x + 1500, y, size > 20 ? "Åäö 12" : "Åäö Sjön 123");
    s.text(t.num, size, x + (size > 20 ? 6500 : 5500), y - 300, "Öst", 30);
    s.text(t.num, size, x + (size > 20 ? 9500 : 8500), y + 300, size > 20 ? "A\r\ng" : "Två\r\nrader gjy");
    s.cells.push({ test: "text", sym: t.num, box: [x - 100, y - 1700, x + 12300, y + 1500] });
  });
  y -= 4500;

  const odd: [string, (x: number, y: number) => void][] = [];
  const line = (n: number, title: string, points: Pt[], more?: Partial<SheetObject>) =>
    has(n) && odd.push([`${number(n)} ${title}`, (x, yy) => s.add(n, 2, at(x, yy, points), more)]);
  const area = (n: number, title: string, points: Pt[], more?: Partial<SheetObject>) =>
    has(n) && odd.push([`${number(n)} ${title}`, (x, yy) => s.add(n, 3, at(x, yy, points), more)]);
  const hairpin: Pt[] = [[0, 0], [1200, 100], [0, 250], [1200, 900]];
  const dense: Pt[] = Array.from({ length: 81 }, (_, i) => [i * 15, 500 + 350 * Math.sin(i / 6)]);
  const ring: Pt[] = [[0, 0], [1200, 0], [1200, 1000], [0, 1000], [0, 0]];
  for (const n of [505_000, 502_000, 104_000, 516_000, 304_000]) {
    line(n, "dubbla punkter", [[0, 0], [400, 0], [400, 0], [400, 0], [1200, 500], [1200, 500]]);
    line(n, "noll-längd", [[300, 300], [300, 300]]);
    line(n, "hårnål", hairpin);
    line(n, "täta punkter", dense);
    line(n, "sluten fyrkant", ring);
    line(n, "sluten fyrkant, hörn", ring.map(([x, yy]) => [x, yy, { corner: true }]));
    line(n, "lucka 8", [[0, 300], [400, 300, { gap: true }], [800, 300, { gap: true }], [1300, 300]]);
    line(n, "dold", [[0, 300], [1200, 300]], { status: 2 });
  }
  for (const n of [502_000, 502_001, 511_000, 509_000, 532_001]) {
    line(n, "utan vänster", [[0, 300], [400, 300, { noLeft: true }], [900, 300], [1400, 300]]);
    line(n, "utan höger", [[0, 300], [400, 300, { noRight: true }], [900, 300], [1400, 300]]);
    line(n, "utan båda, böj", [[0, 0], [600, 0, { noLeft: true, noRight: true }], [600, 600], [1400, 800]]);
  }
  for (const n of [521_002, 709_001, 709_003, 403_000, 308_000, 402_000]) {
    area(n, "rosett", [[0, 0], [1200, 1000], [1200, 0], [0, 1000], [0, 0]]);
    area(n, "stjärna", [[200, 0], [600, 1100], [1000, 0], [0, 700], [1200, 700], [200, 0]]);
    area(n, "två hål, överlapp", [...square(0, 0, 1300, 1000), ...circle(500, 500, 280, true), ...circle(800, 500, 280, true)]);
    area(n, "hål utanför", [...square(0, 0, 900, 1000), ...circle(900, 500, 280, true)]);
    area(n, "inte sluten", [[0, 0], [1200, 0], [1200, 1000], [0, 1000]]);
    area(n, "kant utan bit", [[0, 0], [1200, 0, { gap: true }], [1200, 1000, { gap: true }], [0, 1000], [0, 0]]);
    area(n, "dold", ring, { status: 2 });
  }
  odd.forEach(([title, draw], i) => {
    const [x, yy] = [(i % 16) * 2350, y - Math.floor(i / 16) * 1900];
    s.label(x, yy + 1200, title);
    draw(x + 100, yy);
    s.cells.push({ test: title, sym: 0, box: [x - 100, yy - 200, x + 2000, yy + 1150] });
  });
  s.finish();
}

// Sheet 4: symbols made here, one for each rule, with everything else alike.
{
  const s = new Sheet("4-regler", "4 Regler: ett fält i taget");
  let next = 950_000;
  const black = s.extra[1]!.get(4);
  // The last match: colours are listed topmost first, and these must lie under the black.
  const color = (want: RegExp) => {
    const f = donor.strings.filter((c) => c.type === 9).map((c) => new TextDecoder().decode(c.bytes).split("\0")[0]!).findLast((t) => want.test(t));
    return Number(/\tn(\d+)/.exec(f ?? "")?.[1] ?? black);
  };
  const yellow = color(/\tc0\tm(2[0-9]|3[0-9])\ty(7|8)/);
  const blue = color(/\tc100\tm0\ty0\tk0/);
  // A plain line to start from: every field of the line symbol set to nothing.
  const plainSource = kind(2).find((l) => [64, 66, 68, 70, 72].every((f) => l.get(f) === 0))!;
  const tagged = kind(2).find((l) => l.num === 516_000) ?? kind(2).find((l) => l.get(64) > 0)!;
  const blank = (from: SymbolRecord, title: string) => {
    const r = from.copy(next++, title, 200);
    for (let f = 0; f < 64; f += 2) r.set(f, 0);
    return r.set(0, black).set(22, 1);
  };
  const lines: [SymbolRecord, string][] = [];
  const line = (title: string, fields: Record<number, number>, from = plainSource) => {
    const r = blank(from, title);
    for (const [f, v] of Object.entries(fields)) r.set(Number(f), v);
    lines.push([r, title]);
    return r;
  };
  // Field offsets: 2 width, 4 style, 6/8 offsets, 10 main, 12 end, 14 gap, 16 second gap,
  // 18 end gap, 20 least gaps, 22 symbols together, 24 their distance, 26 double mode,
  // 28 fill on, 30 fill, 32/34 side colours, 36 width, 38/40 side widths, 42/44 side dashes,
  // 52 decrease, 54/56 its sizes, 58/60/62 framing, 74 which symbols are used.
  for (let style = 0; style <= 6; style++) line(`stil ${style}`, { 2: 90, 4: style });
  for (let style = 0; style <= 6; style++) line(`stil ${style} streckad`, { 2: 60, 4: style, 10: 200, 12: 200, 14: 80 });
  for (const min of [-1, 0, 1, 2]) {
    line(`min ${min}, slut = huvud`, { 2: 25, 10: 200, 12: 200, 14: 25, 20: min });
    line(`min ${min}, slut = halva`, { 2: 25, 10: 200, 12: 100, 14: 25, 20: min });
    line(`min ${min}, slut 0`, { 2: 25, 10: 200, 12: 0, 14: 25, 20: min });
  }
  line("andra gap", { 2: 25, 10: 225, 12: 225, 14: 80, 16: 25 });
  line("andra och slutgap", { 2: 25, 10: 225, 12: 225, 14: 80, 16: 25, 18: 25 });
  line("slutgap", { 2: 25, 10: 225, 12: 225, 14: 80, 18: 25 });
  line("gap större än streck", { 2: 25, 10: 50, 12: 50, 14: 120 });
  line("indrag 100/0", { 2: 40, 6: 100 });
  line("indrag 0/100", { 2: 40, 8: 100 });
  line("indrag 100/100 streckad", { 2: 25, 6: 100, 8: 100, 10: 200, 12: 200, 14: 25 });
  line("indrag 100/100 spetsig", { 2: 40, 4: 3, 6: 100, 8: 100 });
  const dbl = { 26: 1, 28: 1, 30: yellow, 32: black, 34: blue, 36: 80, 38: 14, 40: 30 };
  line("dubbel, olika sidor", dbl);
  line("dubbel, utan fyllning", { ...dbl, 28: 0 });
  line("dubbel, stil 4", { ...dbl, 4: 4 });
  line("dubbel, stil 1", { ...dbl, 4: 1 });
  for (const mode of [2, 3, 4]) line(`dubbel, läge ${mode}`, { ...dbl, 26: mode, 42: 200, 44: 60 });
  line("dubbel, bara vänster", { ...dbl, 40: 0 });
  line("dubbel och streckad mitt", { ...dbl, 2: 20, 10: 200, 12: 200, 14: 50 });
  for (const style of [0, 1, 4]) line(`ram, stil ${style}`, { 2: 25, 10: 200, 12: 200, 14: 60, 58: yellow, 60: 90, 62: style });
  line("ram och dubbel", { ...dbl, 58: blue, 60: 180, 62: 4 });
  for (const count of [0, 1, 2, 3]) line(`${count} tecken ihop`, { 2: 14, 10: 250, 12: 125, 22: count, 24: 50 }, tagged);
  line("tecken, slut 0", { 2: 14, 10: 200, 12: 0 }, tagged);
  line("tecken i gap", { 2: 14, 10: 200, 12: 200, 14: 80 }, tagged);
  line("tecken, andra gap", { 2: 14, 10: 200, 12: 100, 16: 40 }, tagged);
  line("tecken, min 1", { 2: 14, 10: 200, 12: 100, 20: 1 }, tagged);
  line("tecken, min -1", { 2: 14, 10: 200, 12: 100, 20: -1 }, tagged);
  line("tecken och indrag", { 2: 14, 6: 100, 8: 100, 10: 200, 12: 100 }, tagged);
  line("avtar mot slutet", { 2: 14, 10: 100, 12: 50, 52: 1, 54: 40, 56: 40 }, tagged);
  line("avtar mot båda", { 2: 14, 10: 100, 12: 50, 52: 2, 54: 40, 56: 40 }, tagged);
  // The same elements again as secondary, corner, start and end symbols.
  const own = tagged.bytes.slice(796 + 76, 796 + 76 + tagged.get(64) * 8);
  const places: [string, number, number][] = [["andratecken", 66, 0], ["hörntecken", 68, 4], ["starttecken", 70, 1], ["sluttecken", 72, 2]];
  for (const [title, field, flag] of places) {
    const r = line(title, { 2: 14, 10: 400, 12: 200 }, tagged);
    r.set(field, tagged.get(64)).setByte(74, flag).insert(76 + own.length, own);
  }
  const off = line("starttecken avslaget", { 2: 14, 10: 400, 12: 200 }, tagged);
  off.set(70, tagged.get(64)).setByte(74, 0).insert(76 + own.length, own);
  lines.forEach(([r, title], i) => {
    s.extra.push(r);
    lineStrip(s, r.num, (i % 3) * STRIP.w, -Math.floor(i / 3) * (STRIP.h + 100), title);
  });

  let y = -Math.ceil(lines.length / 3) * (STRIP.h + 100) - 1000;
  const areas: [SymbolRecord, string][] = [];
  const pattern = kind(3).find((a) => a.num === 212_000) ?? kind(3).find((a) => a.bytes[816]! > 0)!;
  const plainArea = s.extra[1]!;
  const hatch = (title: string, mode: number, a1: number, a2 = 0, fill = false) => {
    const r = plainArea.copy(next++, title, 50).setByte(18, fill ? 1 : 0);
    r.set(4, yellow).set(6, mode).set(8, blue).set(10, 15).set(12, 60).set(14, a1 * 10).set(16, a2 * 10);
    areas.push([r, title]);
  };
  hatch("raster 0", 1, 0);
  hatch("raster 30", 1, 30);
  hatch("raster 90", 1, 90);
  hatch("raster 135 och fyllning", 1, 135, 0, true);
  hatch("kors 45/135", 2, 45, 135);
  hatch("kors 0/60", 2, 0, 60);
  for (const mode of [1, 2]) for (const angle of [0, 30]) for (const clip of [0, 1, 2, 3]) {
    const title = `mönster ${mode}, vinkel ${angle}, klipp ${clip}`;
    const r = pattern.copy(next++, title).setByte(20, mode).setByte(21, clip).set(22, 130).set(24, 110).set(26, angle * 10);
    areas.push([r, title]);
  }
  areas.forEach(([r, title], i) => {
    s.extra.push(r);
    areaCell(s, r.num, (i % 7) * 5300, y - Math.floor(i / 7) * 1750, title);
  });
  y -= Math.ceil(areas.length / 7) * 1750 + 1000;

  const label = s.extra[0]!;
  const texts: [string, Record<number, number>][] = [
    ...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((a): [string, Record<number, number>] => [`justering ${a}`, { 44: a }]),
    ["teckenavstånd 20", { 40: 20 }], ["ordavstånd 200", { 42: 200 }], ["radavstånd 200", { 46: 200 }],
    ["fet", { 36: 700 }],
  ];
  texts.forEach(([title, fields], i) => {
    const r = label.copy(next++, title, 100).set(34, 90);
    for (const [f, v] of Object.entries(fields)) r.set(Number(f), v);
    s.extra.push(r);
    const [x, yy] = [(i % 7) * 5300, y - Math.floor(i / 7) * 2200];
    s.label(x, yy + 900, title);
    // A cross where the text is placed.
    s.add(lines[0]![0].num, 2, [[x + 1990, yy], [x + 2010, yy]]);
    s.text(r.num, 9, x + 2000, yy, "Två ord\r\nrad gj");
    s.cells.push({ test: `text ${title}`, sym: r.num, box: [x - 100, yy - 1200, x + 5000, yy + 850] });
  });
  s.finish();
}
