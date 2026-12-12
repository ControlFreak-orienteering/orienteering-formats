/**
 * Writes an OCAD 12/2018 file that has another file's symbols and colours but objects of
 * our own. Used only to make test sheets: the result is opened in OCAD, exported, and
 * compared with how this package draws the same file.
 *
 * Nothing of the source map follows along: its objects, its stored file name and all its
 * parameter strings except the colours, the scale and the view are left out.
 */

export type Pt = [x: number, y: number, flags?: PtFlags];
/** The flags OCAD packs into a point's low bits, see coords.ts. */
export type PtFlags = {
  bez1?: boolean;
  bez2?: boolean;
  corner?: boolean;
  dash?: boolean;
  hole?: boolean;
  /** From here to the next point: a double line's left or right side is not drawn. */
  noLeft?: boolean;
  noRight?: boolean;
  /** A gap in the line, or in an area's border, starts or ends here. */
  gap?: boolean;
};

export type SheetObject = {
  sym: number;
  otp: 1 | 2 | 3 | 4 | 5;
  points: Pt[];
  angle?: number;
  text?: string;
  /** 1 = normal, 2 = hidden. */
  status?: number;
};

const FILE_HEADER = 60;
const SYMBOL_HEADER = 796;
/** The parameter strings that follow along: colours, spot colours, display, view, scale. */
const KEPT_STRINGS = new Set([9, 10, 1024, 1030, 1039]);

/** A symbol record that can be copied and changed field by field. */
export class SymbolRecord {
  constructor(public bytes: Uint8Array) {}
  get view() {
    return new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
  }
  get num() {
    return this.view.getInt32(4, true);
  }
  get otp() {
    return this.bytes[8]!;
  }
  get extent() {
    return this.view.getInt32(16, true);
  }
  get hidden() {
    return (this.bytes[11]! & 2) !== 0;
  }
  get description() {
    return new TextDecoder("utf-16le").decode(this.bytes.slice(56, 120)).split("\0")[0]!;
  }
  /** A 16-bit field counted from where the symbol's own part starts. */
  get(at: number) {
    return this.view.getInt16(SYMBOL_HEADER + at, true);
  }
  set(at: number, value: number) {
    this.view.setInt16(SYMBOL_HEADER + at, value, true);
    return this;
  }
  setByte(at: number, value: number) {
    this.bytes[SYMBOL_HEADER + at] = value;
    return this;
  }
  copy(num: number, description: string, extent = this.extent) {
    const s = new SymbolRecord(this.bytes.slice());
    s.view.setInt32(4, num, true);
    s.view.setInt32(16, extent, true);
    s.bytes.fill(0, 56, 120);
    [...description].slice(0, 31).forEach((c, i) =>
      s.view.setUint16(56 + i * 2, c.charCodeAt(0), true),
    );
    return s;
  }
  /** Inserts bytes after the symbol's own part starts, e.g. more elements. */
  insert(at: number, extra: Uint8Array) {
    const cut = SYMBOL_HEADER + at;
    const out = new Uint8Array(this.bytes.length + extra.length);
    out.set(this.bytes.subarray(0, cut));
    out.set(extra, cut);
    out.set(this.bytes.subarray(cut), cut + extra.length);
    this.bytes = out;
    this.view.setInt32(0, out.length, true);
    return this;
  }
  /** The colour OCAD's object index names: the one the symbol mainly uses. */
  get color() {
    const data = (at: number) => (this.bytes.length > SYMBOL_HEADER + at + 1 ? this.get(at) : 0);
    if (this.otp === 1) return data(6);
    if (this.otp === 2) return data(2) > 0 ? data(0) : data(26) > 0 ? data(32) : data(78);
    if (this.otp === 3) return this.bytes[SYMBOL_HEADER + 18] ? data(4) : data(6) ? data(8) : data(38);
    return data(32);
  }
}

export class Donor {
  readonly symbols: SymbolRecord[] = [];
  readonly strings: { type: number; bytes: Uint8Array }[] = [];
  readonly header: Uint8Array;

  constructor(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint16(4, true);
    if (view.getUint16(0, true) !== 0x0cad || version < 12) {
      throw new Error(`needs an OCAD 12 or 2018 file, this is version ${version}`);
    }
    this.header = bytes.slice(0, FILE_HEADER);
    for (let b = view.getUint32(8, true); b; b = view.getUint32(b, true)) {
      for (let i = 0; i < 256; i++) {
        const at = view.getUint32(b + 4 + i * 4, true);
        if (at) this.symbols.push(new SymbolRecord(bytes.slice(at, at + view.getInt32(at, true))));
      }
    }
    for (let b = view.getUint32(32, true); b; b = view.getUint32(b, true)) {
      for (let i = 0; i < 256; i++) {
        const e = b + 4 + i * 16;
        const at = view.getUint32(e, true);
        const type = view.getInt32(e + 8, true);
        if (at && KEPT_STRINGS.has(type)) {
          this.strings.push({ type, bytes: bytes.slice(at, at + view.getInt32(e + 4, true)) });
        }
      }
    }
  }
}

function pack([x, y, f = {}]: Pt): [number, number] {
  const fx = (f.bez1 ? 1 : 0) | (f.bez2 ? 2 : 0) | (f.noLeft ? 4 : 0) | (f.gap ? 8 : 0);
  const fy = (f.corner ? 1 : 0) | (f.hole ? 2 : 0) | (f.noRight ? 4 : 0) | (f.dash ? 8 : 0);
  return [(Math.round(x) << 8) | fx, (Math.round(y) << 8) | fy];
}

/** Puts the file together: header, the three indexes and then the records. */
export function writeOcad(
  donor: Donor,
  symbols: readonly SymbolRecord[],
  objects: readonly SheetObject[],
  fileName: string,
): Uint8Array {
  const FILE_NAME = 128;
  const blocks = (n: number) => Math.max(1, Math.ceil(n / 256));
  const objectBlock = 4 + 256 * 40;
  const symbolBlock = 4 + 256 * 4;
  const stringBlock = 4 + 256 * 16;
  const objectsAt = FILE_HEADER + FILE_NAME;
  const symbolsAt = objectsAt + blocks(objects.length) * objectBlock;
  const stringsAt = symbolsAt + blocks(symbols.length) * symbolBlock;
  let end = stringsAt + blocks(donor.strings.length) * stringBlock;

  const byNum = new Map(symbols.map((s) => [s.num, s]));
  const textSlots = (o: SheetObject) =>
    o.text === undefined ? 0 : Math.max(8, Math.ceil(((o.text.length + 1) * 2) / 8));
  const objectBytes = (o: SheetObject) => 56 + (o.points.length + textSlots(o)) * 8;
  const total =
    end +
    symbols.reduce((n, s) => n + s.bytes.length, 0) +
    donor.strings.reduce((n, s) => n + s.bytes.length, 0) +
    objects.reduce((n, o) => n + objectBytes(o), 0);

  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(donor.header);
  view.setUint32(8, symbolsAt, true);
  view.setUint32(12, objectsAt, true);
  view.setUint32(32, stringsAt, true);
  view.setUint32(36, FILE_HEADER, true);
  view.setUint32(40, FILE_NAME, true);
  view.setUint32(56, 0, true); // no multi-representation
  out.set(new TextEncoder().encode(fileName).subarray(0, FILE_NAME - 1), FILE_HEADER);

  const chain = (at: number, count: number, size: number) => {
    for (let i = 0; i + 1 < count; i++) view.setUint32(at + i * size, at + (i + 1) * size, true);
  };
  chain(objectsAt, blocks(objects.length), objectBlock);
  chain(symbolsAt, blocks(symbols.length), symbolBlock);
  chain(stringsAt, blocks(donor.strings.length), stringBlock);
  const entry = (at: number, i: number, block: number, size: number) =>
    at + Math.floor(i / 256) * block + 4 + (i % 256) * size;

  symbols.forEach((s, i) => {
    out.set(s.bytes, end);
    view.setUint32(end, s.bytes.length, true);
    view.setUint32(end + 20, 0, true);
    view.setUint32(entry(symbolsAt, i, symbolBlock, 4), end, true);
    end += s.bytes.length;
  });
  donor.strings.forEach((s, i) => {
    out.set(s.bytes, end);
    const e = entry(stringsAt, i, stringBlock, 16);
    view.setUint32(e, end, true);
    view.setInt32(e + 4, s.bytes.length, true);
    view.setInt32(e + 8, s.type, true);
    end += s.bytes.length;
  });
  objects.forEach((o, i) => {
    const symbol = byNum.get(o.sym);
    if (!symbol) throw new Error(`symbol ${o.sym} is missing`);
    const size = objectBytes(o);
    const e = entry(objectsAt, i, objectBlock, 40);
    // The bounding box OCAD uses to decide what to redraw: the points and the symbol's reach.
    const xs = o.points.map((p) => p[0]);
    const ys = o.points.map((p) => p[1]);
    const box = [
      Math.min(...xs) - symbol.extent,
      Math.min(...ys) - symbol.extent,
      Math.max(...xs) + symbol.extent,
      Math.max(...ys) + symbol.extent,
    ];
    box.forEach((v, k) => view.setInt32(e + k * 4, Math.round(v) << 8, true));
    view.setUint32(e + 16, end, true);
    view.setUint32(e + 20, size, true);
    view.setInt32(e + 24, o.sym, true);
    out[e + 28] = o.otp;
    out[e + 30] = o.status ?? 1;
    view.setInt16(e + 32, symbol.color, true);

    view.setInt32(end, o.sym, true);
    out[end + 4] = o.otp;
    view.setInt16(end + 6, Math.round((o.angle ?? 0) * 10), true);
    view.setUint32(end + 44, o.points.length, true);
    view.setUint16(end + 48, textSlots(o), true);
    let at = end + 56;
    for (const p of o.points) {
      const [x, y] = pack(p);
      view.setInt32(at, x, true);
      view.setInt32(at + 4, y, true);
      at += 8;
    }
    [...(o.text ?? "")].forEach((c, k) => view.setUint16(at + k * 2, c.charCodeAt(0), true));
    end += size;
  });
  return out;
}
