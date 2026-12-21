/**
 * From the map's own coordinates to latitude and longitude, and back.
 *
 * A georeferenced map carries three things: where the map's origin lies in
 * a grid (east/north in metres), which grid it is, and how much the map is
 * rotated against it. With them every point on the map can be converted to
 * WGS84: what `<Position>` in an IOF file wants, and what timing and GPS
 * systems read.
 *
 * Only transverse Mercator grids are converted, and only those on WGS84 or
 * a datum within a couple of metres of it: ETRS89, GDA and NAD83. That covers UTM, SWEREF 99
 * and the Finnish ETRS-GK zones, which in practice is all Nordic orienteering, and grids such
 * as Portugal's PT-TM06. Older national systems (RT 90,
 * ED 50, NGO 1948, KKJ, OSGB) also need a datum transformation, and no
 * coordinates are better than coordinates a hundred metres off: they give
 * `null`.
 */

/** An ellipsoid: semi-major axis `a` in metres and flattening `f`. */
export type Ellipsoid = { a: number; f: number };

/** GRS 80, used by ETRS89 and SWEREF 99. */
const GRS80: Ellipsoid = { a: 6378137, f: 1 / 298.257222101 };
/** WGS 84. Differs from GRS 80 by less than a millimetre in the semi-axes. */
const WGS84: Ellipsoid = { a: 6378137, f: 1 / 298.257223563 };

/** A transverse Mercator projection (UTM, SWEREF 99 TM, ETRS-GKn). */
export type TransverseMercator = {
  /** Central meridian, degrees east. */
  centralMeridian: number;
  /** Latitude northings are counted from, in degrees. Zero except in a few grids. */
  latitudeOfOrigin: number;
  /** Scale factor on the central meridian. */
  scaleFactor: number;
  /** False easting in metres. */
  falseEasting: number;
  /** False northing in metres. */
  falseNorthing: number;
  /** The ellipsoid. */
  ellipsoid: Ellipsoid;
};

/** A position on earth in WGS84, in degrees. */
export type LatLng = { lat: number; lng: number };

/**
 * Where a map lies on earth: its origin in a projected grid, and its rotation against
 * the grid. The same shape as `ExchangeGeoreference` in a `.cfpack`.
 */
export type MapGeoreference = {
  /** Grid easting of the map's own origin, in metres. */
  easting: number;
  /** Grid northing of the map's own origin, in metres. */
  northing: number;
  /**
   * The angle from grid north to map north, in degrees clockwise.
   *
   * An orienteering map is drawn with magnetic north up, and grid north
   * points another way; the difference is what OCAD calls "real world
   * angle" and Mapper calls `grivation`. Almost always under two degrees,
   * but over a map's width even that becomes tens of metres.
   */
  grivationDeg: number;
  /** The grid. */
  projection: TransverseMercator;
};

const RAD = Math.PI / 180;

function tm(
  centralMeridian: number,
  scaleFactor: number,
  falseEasting: number,
  options: {
    falseNorthing?: number;
    latitudeOfOrigin?: number;
    ellipsoid?: Ellipsoid;
  } = {},
): TransverseMercator {
  return {
    centralMeridian,
    latitudeOfOrigin: options.latitudeOfOrigin ?? 0,
    scaleFactor,
    falseEasting,
    falseNorthing: options.falseNorthing ?? 0,
    ellipsoid: options.ellipsoid ?? GRS80,
  };
}

/**
 * A UTM zone's projection. Zone 1 starts at 180° west, and each zone is six degrees wide.
 *
 * @param zone - The zone, 1–60.
 * @param south - Whether it is the southern hemisphere.
 * @returns The projection, or `null` for a zone that does not exist.
 */
export function utmProjection(
  zone: number,
  south: boolean,
): TransverseMercator | null {
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) return null;
  return tm(6 * zone - 183, 0.9996, 500000, {
    falseNorthing: south ? 10_000_000 : 0,
    ellipsoid: WGS84,
  });
}

/** SWEREF 99's twelve local zones, in EPSG order from 3007. */
const SWEREF99_LOCAL_MERIDIANS = [12, 13.5, 15, 16.5, 18, 14.25, 15.75, 17.25, 18.75, 20.25, 21.75, 23.25]; // prettier-ignore

/** NAD83 / UTM in EPSG's numbers, as runs of zones: first code, first zone, last zone. */
const NAD83_UTM: readonly (readonly [number, number, number])[] = [
  [26901, 1, 23], // NAD83
  [3372, 59, 60],
  [9712, 24, 24],
  [2955, 11, 13], // NAD83(CSRS), Canada
  [2958, 17, 21],
  [3154, 7, 10],
  [3158, 14, 16],
  [3761, 22, 22],
  [9709, 23, 23],
  [9713, 24, 24],
  [22207, 7, 22], // NAD83(CSRS)v2, v3, v4, v6, v7 and v8
  [22307, 7, 22],
  [22407, 7, 22],
  [22607, 7, 22],
  [22707, 7, 22],
  [22807, 7, 22],
  [3740, 10, 19], // NAD83(HARN), USA
  [3750, 4, 5],
  [3706, 59, 60], // NAD83(NSRS2007)
  [3708, 1, 19],
  [6328, 59, 60], // NAD83(2011)
  [6330, 1, 19],
  [6634, 4, 5], // NAD83(PA11), Hawaii
];

/** The northern UTM zone of an EPSG code for NAD83 / UTM, or `null` for another code. */
function nad83UtmZone(code: number): number | null {
  return zoneIn(NAD83_UTM, code);
}

/**
 * Canada's Modified Transverse Mercator, used in Québec, Ontario and the Atlantic provinces:
 * three degrees wide zones, 1 in Newfoundland to 17 in Ontario.
 */
const MTM_MERIDIANS = [-53, -56, -58.5, -61.5, -64.5, -67.5, -70.5, -73.5, -76.5, -79.5, -82.5, -81, -84, -87, -90, -93, -96]; // prettier-ignore

const CANADIAN_MTM: readonly (readonly [number, number, number])[] = [
  [32181, 1, 17], // NAD83
  [2945, 3, 10], // NAD83(CSRS)
  [26891, 11, 17],
  [26898, 1, 2],
  [22348, 8, 17], // NAD83(CSRS)v3
  [22641, 1, 6], // NAD83(CSRS)v6
  [22648, 8, 17],
];

function canadianMtmZone(code: number): number | null {
  return zoneIn(CANADIAN_MTM, code);
}

function zoneIn(
  runs: readonly (readonly [number, number, number])[],
  code: number,
): number | null {
  if (!Number.isInteger(code)) return null;
  for (const [first, from, to] of runs) {
    const zone = code - first + from;
    if (code >= first && zone <= to) return zone;
  }
  return null;
}

/**
 * The projection for an EPSG code, or `null` for codes this module cannot
 * compute with; see the module comment for which they are and why.
 *
 * @param code - The EPSG code, e.g. 3006 for SWEREF 99 TM.
 */
export function projectionForEpsg(code: number): TransverseMercator | null {
  // SWEREF 99 TM, the grid Swedish maps are almost always in.
  if (code === 3006) return tm(15, 0.9996, 500000);
  // SWEREF 99 12 00 … 23 15. Lokala zoner: ingen skalfaktor, eget origo.
  if (code >= 3007 && code <= 3018) {
    return tm(SWEREF99_LOCAL_MERIDIANS[code - 3007]!, 1, 150000);
  }
  // LKS-92 / Latvia TM: false northing −6 000 000 m, so that Latvia's northings are small.
  if (code === 3059) return tm(24, 0.9996, 500000, { falseNorthing: -6000000 });
  // LKS-94 / Lithuania TM.
  if (code === 3346) return tm(24, 0.9998, 500000);
  // ETRS89 / Poland CS92: one zone over the whole country.
  if (code === 2180) return tm(19, 0.9993, 500000, { falseNorthing: -5300000 });
  // ETRS89 / Poland CS2000 zones 5–8: 15°, 18°, 21° and 24° E, the zone in the millions.
  if (code >= 2176 && code <= 2179) {
    const zone = code - 2171;
    return tm(zone * 3, 0.999923, zone * 1000000 + 500000);
  }
  // IRENET95 / Irish Transverse Mercator.
  if (code === 2157) {
    return tm(-8, 0.99982, 600000, {
      falseNorthing: 750000,
      latitudeOfOrigin: 53.5,
    });
  }
  // ETRS89 / Portugal TM06: one grid over mainland Portugal, its origin in the middle of the
  // country, so that eastings and northings are negative in the west and south.
  if (code === 3763) {
    return tm(-8.133108333333333, 1, 0, { latitudeOfOrigin: 39.66825833333333 });
  }
  // NZGD2000 / New Zealand Transverse Mercator 2000.
  if (code === 2193)
    return tm(173, 0.9996, 1600000, { falseNorthing: 10000000 });
  // GDA94 / MGA zones 48–58 and GDA2020 / MGA zones 46–59: UTM's southern zones.
  if (code >= 28348 && code <= 28358) return utmProjection(code - 28300, true);
  if (code >= 7846 && code <= 7859) return utmProjection(code - 7800, true);
  // ETRS-TM35FIN: UTM zone 35 over all of Finland.
  if (code === 3067) return tm(27, 0.9996, 500000);
  // ETRS-GK19FIN … ETRS-GK31FIN.
  if (code >= 3126 && code <= 3138) return tm(19 + (code - 3126), 1, 500000);
  // ETRS89 / UTM-zon 28N–38N.
  if (code >= 25828 && code <= 25838) return utmProjection(code - 25800, false);
  // NAD83, in all its realisations: one to two metres from WGS84, as the GDA grids are.
  const nad83 = nad83UtmZone(code);
  if (nad83 !== null) return utmProjection(nad83, false);
  const mtm = canadianMtmZone(code);
  if (mtm !== null) return tm(MTM_MERIDIANS[mtm - 1]!, 0.9999, 304800);
  // WGS 84 / UTM, northern and southern hemisphere.
  if (code >= 32601 && code <= 32660) return utmProjection(code - 32600, false);
  if (code >= 32701 && code <= 32760) return utmProjection(code - 32700, true);
  return null;
}

/**
 * The projection for OCAD's grid number (field `i` in parameter string
 * 1039). The number carries grid and zone in one: the grid is the
 * thousands and the zone the rest, and a negative number means the
 * southern hemisphere. The numbers follow OCAD's own table, as
 * OpenOrienteering Mapper reads them.
 *
 * @param gridAndZone - The number from the file.
 * @returns The projection, or `null` for a grid this module does not convert.
 */
export function projectionForOcadGrid(
  gridAndZone: number,
): TransverseMercator | null {
  if (!Number.isFinite(gridAndZone) || gridAndZone === 0) return null;
  const south = gridAndZone < 0;
  const value = Math.abs(Math.trunc(gridAndZone));
  const grid = Math.trunc(value / 1000);
  const zone = value % 1000;

  if (grid === 2) return utmProjection(zone, south);
  // Sweden: zone 2 is SWEREF 99 TM, zones 3–14 the local zones.
  if (grid === 13 && zone >= 2 && zone <= 14)
    return projectionForEpsg(3004 + zone);
  // Finland: zone 5 is TM35FIN, zones 19–31 the ETRS-GK zones. The older
  // KKJ zones are on another datum and are left alone.
  if (grid === 6 && zone === 5) return projectionForEpsg(3067);
  if (grid === 6 && zone >= 19 && zone <= 31)
    return projectionForEpsg(3107 + zone);
  // Germany: zones 6–8 are ETRS89 / UTM 31N–33N.
  if (grid === 8 && zone >= 6 && zone <= 8)
    return projectionForEpsg(25825 + zone);
  // Ireland: zone 3 is the Irish Transverse Mercator (the older Irish Grids need a datum shift).
  if (grid === 9 && zone === 3) return projectionForEpsg(2157);
  if (grid === 19 && zone === 0) return projectionForEpsg(2193);
  // Australia: zones 1–11 are GDA94 / MGA 48–58, zones 16–23 GDA2020 / MGA 49–56.
  if (grid === 20 && zone >= 1 && zone <= 11)
    return projectionForEpsg(28347 + zone);
  if (grid === 20 && zone >= 16 && zone <= 23)
    return projectionForEpsg(7833 + zone);
  if (grid === 26 && zone === 0) return projectionForEpsg(3346);
  if (grid === 28 && zone === 0) return projectionForEpsg(3059);
  // Poland: zone 1 is CS92, zones 2–5 the CS2000 zones.
  if (grid === 48 && zone === 1) return projectionForEpsg(2180);
  if (grid === 48 && zone >= 2 && zone <= 5)
    return projectionForEpsg(2174 + zone);
  // NAD83 / UTM 1N–23N. OCAD's numbers skip 3, so from 4 on they are one above the zone.
  if (grid === 62 && zone >= 1 && zone <= 24 && zone !== 3)
    return projectionForEpsg(26900 + (zone < 3 ? zone : zone - 1));
  // ETRS89 / UTM 28N–38N.
  if (grid === 63 && zone >= 1 && zone <= 11)
    return projectionForEpsg(25827 + zone);
  return null;
}

/**
 * Are the string's coordinates already on WGS84?
 *
 * A missing datum means WGS84 in PROJ, so silence is accepted. If anything
 * other than WGS84, NAD83 or GRS 80 is named, or there is a `+towgs84` with
 * anything but zeros, a datum transformation is needed, and then nothing
 * is converted at all.
 */
function datumIsWgs84Like(spec: string): boolean {
  const named = /\+(?:datum|ellps)\s*=\s*(\S+)/i.exec(spec);
  if (named && !/^(WGS84|GRS80|ETRS89|NAD83)$/i.test(named[1]!)) return false;
  const shift = /\+towgs84\s*=\s*(\S+)/i.exec(spec);
  return !shift || shift[1]!.split(",").every((v) => Number(v) === 0);
}

/**
 * The projection from a PROJ.4 string, as OpenOrienteering Mapper writes
 * it. Three forms occur: a plain EPSG reference, a UTM zone, and a
 * spelled-out transverse Mercator; the last needs no table at all.
 *
 * @param spec - The PROJ.4 string.
 * @returns The projection, or `null` for one this module does not convert.
 */
export function projectionFromProj4(spec: string): TransverseMercator | null {
  const epsg = /\+init\s*=\s*epsg:(\d+)/i.exec(spec);
  if (epsg) return projectionForEpsg(Number(epsg[1]));

  const field = (name: string): number | null => {
    const m = new RegExp(`\\+${name}\\s*=\\s*(-?[\\d.]+)`).exec(spec);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  };

  if (!datumIsWgs84Like(spec)) return null;

  if (/\+proj\s*=\s*utm\b/i.test(spec)) {
    const zone = field("zone");
    return zone === null ? null : utmProjection(zone, /\+south\b/i.test(spec));
  }

  if (/\+proj\s*=\s*tmerc\b/i.test(spec)) {
    const lon0 = field("lon_0");
    if (lon0 === null) return null;
    return tm(lon0, field("k_0") ?? field("k") ?? 1, field("x_0") ?? 0, {
      falseNorthing: field("y_0") ?? 0,
      latitudeOfOrigin: field("lat_0") ?? 0,
    });
  }
  return null;
}

/** The names WKT gives transverse Mercator: OGC's, Esri's and WKT 2's. */
const WKT_TM = /"(?:Transverse[_ ]Mercator|Gauss[_ ]Kruger)"/i;

/**
 * The projection from a `.prj` file: the grid in well-known text, as GIS programs save it
 * beside a world file or a shapefile. Esri's form, OGC's and WKT 2 are read.
 *
 * Only metric transverse Mercator grids on WGS84 or a datum within a couple of metres of it
 * are converted, as for the other sources; see the module comment.
 *
 * @param wkt - The file's text.
 * @returns The projection, or `null` for one this module does not convert.
 */
export function projectionFromWkt(wkt: string): TransverseMercator | null {
  if (!/^\s*PROJ(?:CS|CRS|ECTEDCRS)\s*\[/i.test(wkt)) return null;
  // A vertical system after the map grid ("COMPD_CS") never starts with PROJCS, so the
  // whole text is about one grid.
  const method = /(?:PROJECTION|METHOD)\s*\[\s*("[^"]*")/i.exec(wkt)?.[1];
  if (!method || !WKT_TM.test(method)) return null;

  const ellipsoid =
    /(?:SPHEROID|ELLIPSOID)\s*\[\s*"[^"]*"\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(wkt);
  if (!ellipsoid) return null;
  const inverseFlattening = Number(ellipsoid[2]);
  if (Number(ellipsoid[1]) !== GRS80.a || Math.abs(inverseFlattening - 298.2572) > 0.0001)
    return null;
  const shift = /TOWGS84\s*\[([^\]]*)\]/i.exec(wkt);
  if (shift && shift[1]!.split(",").some((v) => Number(v) !== 0)) return null;
  const meridian = /PRIMEM\s*\[\s*"[^"]*"\s*,\s*(-?[\d.]+)/i.exec(wkt);
  if (meridian && Number(meridian[1]) !== 0) return null;

  // Every unit is either the metre or the degree: a grid in feet is left out.
  const units = wkt.matchAll(/UNIT\s*\[\s*"[^"]*"\s*,\s*([\d.eE+-]+)/gi);
  for (const unit of units) {
    const size = Number(unit[1]);
    if (size !== 1 && Math.abs(size - RAD) > 1e-9) return null;
  }

  const parameters = new Map<string, number>();
  for (const m of wkt.matchAll(/PARAMETER\s*\[\s*"([^"]*)"\s*,\s*(-?[\d.]+(?:[eE][+-]?\d+)?)/gi)) {
    parameters.set(m[1]!.toLowerCase().replaceAll(" ", "_"), Number(m[2]));
  }
  const value = (...names: string[]): number | undefined =>
    names.map((name) => parameters.get(name)).find((v) => v !== undefined);
  const lon0 = value("central_meridian", "longitude_of_natural_origin");
  const east = value("false_easting");
  if (lon0 === undefined || east === undefined) return null;
  return tm(lon0, value("scale_factor", "scale_factor_at_natural_origin") ?? 1, east, {
    falseNorthing: value("false_northing") ?? 0,
    latitudeOfOrigin: value("latitude_of_origin", "latitude_of_natural_origin") ?? 0,
    ellipsoid: Math.abs(inverseFlattening - 1 / WGS84.f) < 1e-7 ? WGS84 : GRS80,
  });
}

/**
 * The grid as well-known text for a `.prj` file, in Esri's form, which GIS programs read
 * and {@link projectionFromWkt} reads back.
 *
 * @param p - The grid.
 * @param name - The grid's name in the file, e.g. "WGS_1984_UTM_Zone_18N".
 */
export function projectionToWkt(p: TransverseMercator, name: string): string {
  const wgs84 = p.ellipsoid.f === WGS84.f;
  const geographic = wgs84
    ? 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]]'
    : 'GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]]';
  return (
    `PROJCS["${name.replaceAll('"', "")}",${geographic},PRIMEM["Greenwich",0.0],` +
    'UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],' +
    `PARAMETER["False_Easting",${p.falseEasting}],PARAMETER["False_Northing",${p.falseNorthing}],` +
    `PARAMETER["Central_Meridian",${p.centralMeridian}],PARAMETER["Scale_Factor",${p.scaleFactor}],` +
    `PARAMETER["Latitude_Of_Origin",${p.latitudeOfOrigin}],UNIT["Meter",1.0]]`
  );
}

/**
 * The Gauss–Krüger series, forwards: latitude and longitude to the grid's
 * east and north. The series is cut after the fourth order, which stays
 * within a millimetre or so in a zone-wide belt: more than enough for a
 * control.
 */
function project(
  p: TransverseMercator,
  latDeg: number,
  lngDeg: number,
): [number, number] {
  const { a, f } = p.ellipsoid;
  const e2 = f * (2 - f);
  const n = f / (2 - f);
  const aRoof = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);

  const A = e2;
  const B = (5 * e2 ** 2 - e2 ** 3) / 6;
  const C = (104 * e2 ** 3 - 45 * e2 ** 4) / 120;
  const D = (1237 * e2 ** 4) / 1260;

  const b1 = n / 2 - (2 * n ** 2) / 3 + (5 * n ** 3) / 16 + (41 * n ** 4) / 180;
  const b2 = (13 * n ** 2) / 48 - (3 * n ** 3) / 5 + (557 * n ** 4) / 1440;
  const b3 = (61 * n ** 3) / 240 - (103 * n ** 4) / 140;
  const b4 = (49561 * n ** 4) / 161280;

  const phi = latDeg * RAD;
  const dLon = (lngDeg - p.centralMeridian) * RAD;
  const s = Math.sin(phi);
  const phiStar =
    phi -
    Math.sin(phi) * Math.cos(phi) * (A + B * s ** 2 + C * s ** 4 + D * s ** 6);
  const xi = Math.atan(Math.tan(phiStar) / Math.cos(dLon));
  const eta = Math.atanh(Math.cos(phiStar) * Math.sin(dLon));

  const north =
    p.scaleFactor *
    aRoof *
    (xi +
      b1 * Math.sin(2 * xi) * Math.cosh(2 * eta) +
      b2 * Math.sin(4 * xi) * Math.cosh(4 * eta) +
      b3 * Math.sin(6 * xi) * Math.cosh(6 * eta) +
      b4 * Math.sin(8 * xi) * Math.cosh(8 * eta));
  const east =
    p.scaleFactor *
    aRoof *
    (eta +
      b1 * Math.cos(2 * xi) * Math.sinh(2 * eta) +
      b2 * Math.cos(4 * xi) * Math.sinh(4 * eta) +
      b3 * Math.cos(6 * xi) * Math.sinh(6 * eta) +
      b4 * Math.cos(8 * xi) * Math.sinh(8 * eta));

  return [east + p.falseEasting, north + p.falseNorthing];
}

/**
 * The same series backwards: the grid's east and north to latitude and longitude.
 *
 * @param p - The grid.
 * @param easting - Grid easting in metres.
 * @param northing - Grid northing in metres.
 * @returns The position in WGS84.
 */
export function unproject(
  p: TransverseMercator,
  easting: number,
  northing: number,
): LatLng {
  const { a, f } = p.ellipsoid;
  const e2 = f * (2 - f);
  const n = f / (2 - f);
  const aRoof = (a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64);

  // Northings are counted from `latitudeOfOrigin`, not from the equator.
  // How far north it lies is easiest found with the forward series.
  const originNorth =
    p.latitudeOfOrigin === 0
      ? 0
      : project(
          { ...p, falseEasting: 0, falseNorthing: 0 },
          p.latitudeOfOrigin,
          p.centralMeridian,
        )[1];

  const xi =
    (northing - p.falseNorthing + originNorth) / (p.scaleFactor * aRoof);
  const eta = (easting - p.falseEasting) / (p.scaleFactor * aRoof);

  const d1 = n / 2 - (2 * n ** 2) / 3 + (37 * n ** 3) / 96 - n ** 4 / 360;
  const d2 = n ** 2 / 48 + n ** 3 / 15 - (437 * n ** 4) / 1440;
  const d3 = (17 * n ** 3) / 480 - (37 * n ** 4) / 840;
  const d4 = (4397 * n ** 4) / 161280;

  const xiPrim =
    xi -
    d1 * Math.sin(2 * xi) * Math.cosh(2 * eta) -
    d2 * Math.sin(4 * xi) * Math.cosh(4 * eta) -
    d3 * Math.sin(6 * xi) * Math.cosh(6 * eta) -
    d4 * Math.sin(8 * xi) * Math.cosh(8 * eta);
  const etaPrim =
    eta -
    d1 * Math.cos(2 * xi) * Math.sinh(2 * eta) -
    d2 * Math.cos(4 * xi) * Math.sinh(4 * eta) -
    d3 * Math.cos(6 * xi) * Math.sinh(6 * eta) -
    d4 * Math.cos(8 * xi) * Math.sinh(8 * eta);

  const phiStar = Math.asin(Math.sin(xiPrim) / Math.cosh(etaPrim));
  const dLon = Math.atan(Math.sinh(etaPrim) / Math.cos(xiPrim));

  // The step from conformal to geodetic latitude has a series of its own,
  // not the same as the other way: with the forward coefficients here the
  // latitude ends up over half an arc minute off, that is, over sixty metres.
  const A = e2 + e2 ** 2 + e2 ** 3 + e2 ** 4;
  const B = -(7 * e2 ** 2 + 17 * e2 ** 3 + 30 * e2 ** 4) / 6;
  const C = (224 * e2 ** 3 + 889 * e2 ** 4) / 120;
  const D = -(4279 * e2 ** 4) / 1260;
  const s = Math.sin(phiStar);
  const phi =
    phiStar +
    Math.sin(phiStar) *
      Math.cos(phiStar) *
      (A + B * s ** 2 + C * s ** 4 + D * s ** 6);

  return { lat: phi / RAD, lng: p.centralMeridian + dLon / RAD };
}

/**
 * Where on earth a point on the map lies.
 *
 * No scale factor between ground and grid distances is applied, on
 * purpose, although Mapper writes one (`auxiliary_scale_factor`). That was
 * measured, not assumed: against 22 controls whose `<Position>` Purple Pen
 * computed from the same map's georeference, the error is 0.02 m without
 * the factor and 0.34 m with it, whichever way it is applied. Purple Pen
 * does not apply it, so neither does this, or the same course would point
 * to two places depending on which program wrote the file.
 *
 * @param georef - Where the map lies.
 * @param east - Metres east of the map's own origin, in the map's own
 *   directions (map north up, not grid north). The rotation is applied here.
 * @param north - Metres north of the map's own origin, likewise.
 * @returns The position in WGS84.
 */
export function mapToWgs84(
  georef: MapGeoreference,
  east: number,
  north: number,
): LatLng {
  // The grivation is the angle from grid north to magnetic north, counted
  // clockwise, and the map is drawn with magnetic north up. Map north thus
  // lies at bearing `grivationDeg`, and map east at bearing
  // `grivationDeg + 90`; hence these two lines.
  const g = georef.grivationDeg * RAD;
  const cos = Math.cos(g);
  const sin = Math.sin(g);
  const gridEast = east * cos + north * sin;
  const gridNorth = -east * sin + north * cos;
  return unproject(
    georef.projection,
    georef.easting + gridEast,
    georef.northing + gridNorth,
  );
}

/**
 * `mapToWgs84` backwards: where on the map a point on earth lies, e.g. to
 * draw a phone's GPS position.
 *
 * @param georef - Where the map lies.
 * @param lat - Latitude in WGS84.
 * @param lng - Longitude in WGS84.
 * @returns Metres from the map's own origin, in the map's own directions.
 */
export function wgs84ToMap(
  georef: MapGeoreference,
  lat: number,
  lng: number,
): { east: number; north: number } {
  const [gridE, gridN] = project(georef.projection, lat, lng);
  const dE = gridE - georef.easting;
  const dN = gridN - georef.northing;
  // The same rotation as in `mapToWgs84`, the other way.
  const g = georef.grivationDeg * RAD;
  const cos = Math.cos(g);
  const sin = Math.sin(g);
  return { east: dE * cos - dN * sin, north: dE * sin + dN * cos };
}

/** For tests only: the forward series, so the conversion can be tested both ways. */
export const projectForTest = project;
