import type { ParsedOcadMap } from "./types.js";
/**
 * Parses an .ocd file into a version-independent `ParsedOcadMap`.
 *
 * Supports OCAD 8 through 2018. OCAD 8 has its own layout — the colours live
 * in the file header, the symbol and object records use 16-bit fields — and
 * is read by v8.ts, which produces the same `ParsedOcadMap` so nothing
 * downstream needs to know which it was.
 *
 * OCAD 9 introduced the layout OCAD 10 kept (colours in the parameter
 * strings, 32-bit symbol and object records), and is read the same way.
 * Checked against a real OCAD 9.4 map, drawn with a ski-orienteering track
 * layer that OpenOrienteering Mapper lays exactly over it.
 */
export declare function parseOcadFile(buffer: ArrayBuffer): ParsedOcadMap;
