/**
 * Writing a map file back with a corrected georeference: the same file, with only the place
 * on earth changed — the grid coordinates of the map's origin and the grivation, the two
 * things `MapGeoreference` holds besides its projection. Everything else in the file stays
 * byte for byte (OCAD) or character for character (OpenOrienteering Mapper).
 */
import {
  projectionForEpsg,
  projectionFromProj4,
  unproject,
  utmProjection,
  type TransverseMercator,
} from "./georeference.js";

/** Where the map lies: the grid coordinates of its origin and its grivation (degrees). */
export interface GeoreferencePlace {
  easting: number;
  northing: number;
  grivationDeg: number;
}

/** A number as text with at most `digits` decimals and no trailing zeros. */
function trimmed(n: number, digits: number): string {
  return String(Number(n.toFixed(digits)));
}

const SCALE_RECORD_TYPE = 1039;
const STRING_BLOCK_BYTES = 4 + 256 * 16;

/**
 * The OCAD file with its scale/georeferencing string (record type 1039) moved to `place`:
 * `x` and `y` (the origin in the grid) and `a` (the grivation in degrees) are rewritten and
 * every other field kept. The string is written where it is when it fits, and otherwise at
 * the end of the file, with its index entry pointed there.
 *
 * @throws Error when the file has no scale string.
 */
export function withOcadGeoreferencePlace(
  buffer: ArrayBuffer,
  place: GeoreferencePlace,
): Uint8Array {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let entry = -1;
  const visited = new Set<number>();
  let block = bytes.length >= 36 ? view.getUint32(32, true) : 0;
  while (
    entry < 0 &&
    block > 0 &&
    block <= bytes.length - STRING_BLOCK_BYTES &&
    !visited.has(block)
  ) {
    visited.add(block);
    for (let i = 0; i < 256; i++) {
      const o = block + 4 + i * 16;
      if (
        view.getInt32(o + 8, true) === SCALE_RECORD_TYPE &&
        view.getUint32(o, true) > 0
      ) {
        entry = o;
        break;
      }
    }
    block = view.getUint32(block, true);
  }
  if (entry < 0)
    throw new Error("The OCAD file has no scale string to georeference.");

  const pos = view.getUint32(entry, true);
  const size = view.getUint32(entry + 4, true);
  let end = pos;
  while (end < bytes.length && end < pos + size && bytes[end] !== 0) end++;
  const text = new TextDecoder().decode(bytes.subarray(pos, end));

  // The subject, then tab-separated parts that each start with their letter.
  const [subject = "", ...parts] = text.split("\t");
  const values: Record<string, string> = {
    x: trimmed(place.easting, 3),
    y: trimmed(place.northing, 3),
    a: place.grivationDeg.toFixed(8),
  };
  const kept = parts.map((p) =>
    p[0]! in values ? `${p[0]}${values[p[0]!]}` : p,
  );
  for (const letter of ["x", "y", "a"]) {
    if (!parts.some((p) => p[0] === letter))
      kept.push(`${letter}${values[letter]}`);
  }
  const encoded = new TextEncoder().encode([subject, ...kept].join("\t"));

  if (encoded.length + 1 <= size) {
    const out = bytes.slice();
    out.fill(0, pos, pos + size);
    out.set(encoded, pos);
    return out;
  }
  const out = new Uint8Array(bytes.length + encoded.length + 1);
  out.set(bytes);
  out.set(encoded, bytes.length);
  const outView = new DataView(out.buffer);
  outView.setUint32(entry, bytes.length, true);
  outView.setUint32(entry + 4, encoded.length + 1, true);
  return out;
}

/** The projection of a Mapper file's `<projected_crs>`, as `parseProjection` in omap.ts reads it. */
function omapProjection(crs: string): TransverseMercator | null {
  const spec = /<spec[^>]*>([^<]*)<\/spec>/.exec(crs)?.[1]?.trim();
  if (spec) {
    const fromSpec = projectionFromProj4(spec);
    if (fromSpec) return fromSpec;
  }
  const id = /<projected_crs[^>]*\bid="([^"]*)"/.exec(crs)?.[1] ?? "";
  const parameter =
    /<parameter>([^<]*)<\/parameter>/.exec(crs)?.[1]?.trim() ?? "";
  if (id === "EPSG") {
    const code = Number(parameter);
    return Number.isFinite(code) ? projectionForEpsg(code) : null;
  }
  if (id === "UTM") {
    const zone = Number(/\d+/.exec(parameter)?.[0]);
    return Number.isFinite(zone)
      ? utmProjection(zone, /s/i.test(parameter))
      : null;
  }
  return null;
}

const num = (s: string | undefined) => (s === undefined ? 0 : Number(s) || 0);

/**
 * The Mapper file with its georeferencing moved to `place`. Mapper keeps the georeference as
 * a reference point on the map (`<georeferencing><ref_point>`, in mm) and where it lies in the
 * grid (`<projected_crs><ref_point>`); the map's own point stays, and its grid point is moved
 * so that the map's origin lands on `place.easting`/`northing`, as `parseGeoreferencing` reads
 * it. The grivation is set, a declination is moved as much as the grivation, and the reference
 * point in degrees (`<geographic_crs>`) follows the grid point.
 *
 * @param metersPerUnit - Metres on the ground per map unit (1/1000 mm), as when reading the map.
 * @throws Error when the file has no projected reference point.
 */
export function withOmapGeoreferencePlace(
  xml: string,
  place: GeoreferencePlace,
  metersPerUnit: number,
): string {
  const georef = /<georeferencing\b[^>]*>[\s\S]*?<\/georeferencing>/.exec(xml);
  if (!georef) throw new Error("The Mapper file has no georeferencing.");
  let block = georef[0];
  const crs = /<projected_crs\b[\s\S]*?<\/projected_crs>/.exec(block)?.[0];
  if (!crs || !/<ref_point\b/.test(crs)) {
    throw new Error("The Mapper file has no projected reference point.");
  }
  const projection = omapProjection(crs);

  // The map's own reference point, in mm on paper, before the projected and geographic ones.
  const opening = /^<georeferencing\b[^>]*>/.exec(block)![0];
  const head = block.slice(0, block.indexOf("<projected_crs"));
  const mapRef =
    /<ref_point\b[^>]*>/.exec(head.slice(opening.length))?.[0] ?? "";
  const metersPerMm = metersPerUnit * 1000;
  const east = num(/\bx="([^"]*)"/.exec(mapRef)?.[1]) * metersPerMm;
  // Map y points down: a positive y is a step south.
  const north = -num(/\by="([^"]*)"/.exec(mapRef)?.[1]) * metersPerMm;
  const g = (place.grivationDeg * Math.PI) / 180;
  const refE = place.easting + east * Math.cos(g) + north * Math.sin(g);
  const refN = place.northing - east * Math.sin(g) + north * Math.cos(g);

  const oldGrivation = num(/\bgrivation="([^"]*)"/.exec(opening)?.[1]);
  const delta = place.grivationDeg - oldGrivation;
  let newOpening = /\bgrivation="/.test(opening)
    ? opening.replace(
        /\bgrivation="[^"]*"/,
        `grivation="${trimmed(place.grivationDeg, 6)}"`,
      )
    : opening.replace(/>$/, ` grivation="${trimmed(place.grivationDeg, 6)}">`);
  newOpening = newOpening.replace(
    /\bdeclination="([^"]*)"/,
    (_m, d: string) => `declination="${trimmed(Number(d) + delta, 6)}"`,
  );

  const newCrs = crs.replace(
    /<ref_point\b[^>]*\/>/,
    `<ref_point x="${refE.toFixed(6)}" y="${refN.toFixed(6)}"/>`,
  );
  block = newOpening + block.slice(opening.length).replace(crs, newCrs);
  if (projection) {
    const { lat, lng } = unproject(projection, refE, refN);
    block = block.replace(
      /<ref_point_deg\b[^>]*\/>/,
      `<ref_point_deg lat="${lat.toFixed(8)}" lon="${lng.toFixed(8)}"/>`,
    );
  }
  return (
    xml.slice(0, georef.index) +
    block +
    xml.slice(georef.index + georef[0].length)
  );
}
