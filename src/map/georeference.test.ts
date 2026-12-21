import { describe, expect, it } from "vitest";
import {
  mapToWgs84,
  projectForTest,
  projectionForEpsg,
  projectionForOcadGrid,
  projectionFromProj4,
  projectionFromWkt,
  projectionToWkt,
  unproject,
  utmProjection,
  wgs84ToMap,
  type MapGeoreference,
} from "./georeference.js";

const SWEREF99TM = projectionForEpsg(3006)!;

/**
 * A reference point from an OpenOrienteering Mapper file. The file carries
 * the same point twice, once in the grid and once in degrees, and that is
 * the best check there is: the numbers come from Mapper, not from this
 * code, and each one gives the other.
 */
const REF = {
  easting: 610000,
  northing: 6799000,
  lat: 61.30957535,
  lng: 17.05405951,
};

/** The distance between two positions in metres, roughly, at that latitude. */
const metersApart = (
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
) =>
  Math.hypot(
    (a.lat - b.lat) * 111132,
    (a.lng - b.lng) * 111320 * Math.cos((b.lat * Math.PI) / 180),
  );

describe("unproject", () => {
  it("ger kartfilens egen referenspunkt i grader", () => {
    const got = unproject(SWEREF99TM, REF.easting, REF.northing);
    expect(metersApart(got, REF)).toBeLessThan(0.01);
  });

  it("undoes what the forward projection gave", () => {
    for (const p of [
      SWEREF99TM,
      utmProjection(33, false)!,
      projectionForEpsg(3013)!,
    ]) {
      for (const point of [
        { lat: 55.6, lng: 13.0 },
        { lat: 61.3, lng: 17.05 },
        { lat: 68.4, lng: 22.1 },
      ]) {
        const [e, n] = projectForTest(p, point.lat, point.lng);
        expect(metersApart(unproject(p, e, n), point)).toBeLessThan(0.01);
      }
    }
  });

  it("is right south of the equator", () => {
    const p = utmProjection(56, true)!;
    const point = { lat: -33.86, lng: 151.21 };
    const [e, n] = projectForTest(p, point.lat, point.lng);
    expect(n).toBeGreaterThan(0); // false northing, not a negative number
    expect(metersApart(unproject(p, e, n), point)).toBeLessThan(0.01);
  });
});

describe("which grids can be converted", () => {
  it("recognises OCAD's grid numbers", () => {
    // The grid in the thousands, the zone in the rest. 13002 = Sweden, zone 2.
    expect(projectionForOcadGrid(13002)).toEqual(projectionForEpsg(3006));
    expect(projectionForOcadGrid(13009)).toEqual(projectionForEpsg(3013));
    expect(projectionForOcadGrid(2033)).toEqual(utmProjection(33, false));
    expect(projectionForOcadGrid(6005)).toEqual(projectionForEpsg(3067));
  });

  it("reads a negative number as the southern hemisphere", () => {
    expect(projectionForOcadGrid(-2056)).toEqual(utmProjection(56, true));
    expect(projectionForOcadGrid(-2056)?.falseNorthing).toBe(10_000_000);
  });

  it("refuses grids that would need a datum transformation", () => {
    // RT 90, KKJ, NGO 1948, ED 50, OSGB: coordinates on older datums end up
    // hundreds of metres off if treated as WGS84.
    for (const grid of [
      13001, 6002, 12001, 12011, 5000, 8003, 14001, 7001, 0, 1001,
    ]) {
      expect(projectionForOcadGrid(grid)).toBeNull();
    }
  });

  it("reads Mapper's PROJ.4 strings", () => {
    expect(projectionFromProj4("+init=epsg:3006")).toEqual(SWEREF99TM);
    expect(
      projectionFromProj4("+proj=utm +zone=33 +datum=WGS84 +units=m"),
    ).toEqual(utmProjection(33, false));
    expect(
      projectionFromProj4("+proj=utm +zone=56 +south +datum=WGS84"),
    ).toEqual(utmProjection(56, true));
    // A spelled-out transverse Mercator needs no table at all.
    expect(
      projectionFromProj4(
        "+proj=tmerc +lat_0=0 +lon_0=15 +k=0.9996 +x_0=500000 +y_0=0 +ellps=GRS80",
      ),
    ).toEqual(SWEREF99TM);
  });

  it("refuses a PROJ.4 string on another datum or with another projection", () => {
    expect(
      projectionFromProj4(
        "+proj=tmerc +lon_0=15 +ellps=bessel +towgs84=414,41,603",
      ),
    ).toBeNull();
    expect(
      projectionFromProj4("+proj=lcc +lat_1=49 +lon_0=3 +ellps=GRS80"),
    ).toBeNull();
  });
});

describe("mapToWgs84", () => {
  const georef: MapGeoreference = {
    easting: REF.easting,
    northing: REF.northing,
    grivationDeg: 0,
    projection: SWEREF99TM,
  };

  it("puts the map's origin at the reference point", () => {
    expect(metersApart(mapToWgs84(georef, 0, 0), REF)).toBeLessThan(0.01);
  });

  it("moves north when the map does", () => {
    const north = mapToWgs84(georef, 0, 1000);
    expect(north.lat).toBeGreaterThan(REF.lat);
    expect(metersApart(north, REF)).toBeCloseTo(1000, -1);
  });

  /**
   * The grivation is the angle from grid north to map north, clockwise. A
   * quarter turn should therefore put map north straight east in the grid.
   */
  it("rotates the map against the grid", () => {
    const rotated = { ...georef, grivationDeg: 90 };
    const straightEast = unproject(
      SWEREF99TM,
      REF.easting + 1000,
      REF.northing,
    );
    expect(
      metersApart(mapToWgs84(rotated, 0, 1000), straightEast),
    ).toBeLessThan(0.01);
  });
});

/**
 * All the way, against real numbers: a control in a Purple Pen course file
 * lies 2.57 mm east and 303.58 mm south of the map's origin on a map sheet
 * at 1:5 000, and Purple Pen has itself worked out where that is.
 */
describe("against Purple Pen's own coordinates", () => {
  it("lands on the same point", () => {
    const georef: MapGeoreference = {
      easting: REF.easting,
      northing: REF.northing,
      grivationDeg: 0,
      projection: SWEREF99TM,
    };
    const mm = { x: 2.57, y: -303.58 };
    const got = mapToWgs84(georef, (mm.x * 5000) / 1000, (mm.y * 5000) / 1000);
    const purplePen = { lat: 61.295953601014112, lng: 17.053408981162814 };
    // The file's millimetres have two decimals, so 5 cm resolution.
    expect(metersApart(got, purplePen)).toBeLessThan(0.1);
  });
});

describe("wgs84ToMap", () => {
  const georef: MapGeoreference = {
    easting: REF.easting,
    northing: REF.northing,
    grivationDeg: 1.8,
    projection: SWEREF99TM,
  };

  it("puts the reference point at the map's origin", () => {
    const got = wgs84ToMap(georef, REF.lat, REF.lng);
    expect(Math.hypot(got.east, got.north)).toBeLessThan(0.01);
  });

  it("undoes what mapToWgs84 gave, rotated map and all", () => {
    for (const [east, north] of [
      [0, 1000],
      [-750, 320],
      [1200, -2400],
    ] as const) {
      const { lat, lng } = mapToWgs84(georef, east, north);
      const back = wgs84ToMap(georef, lat, lng);
      expect(Math.hypot(back.east - east, back.north - north)).toBeLessThan(
        0.01,
      );
    }
  });
});

describe("the datum in a PROJ.4 string", () => {
  it("accepts a missing datum, which PROJ takes as WGS84", () => {
    expect(projectionFromProj4("+proj=utm +zone=33")).toEqual(
      utmProjection(33, false),
    );
  });

  it("refuses UTM on an older datum", () => {
    // ED 50 / UTM 33N: the same grid, but the coordinates lie over a
    // hundred metres from WGS84's.
    expect(
      projectionFromProj4(
        "+proj=utm +zone=33 +ellps=intl +towgs84=-87,-98,-121",
      ),
    ).toBeNull();
  });

  it("accepts a towgs84 of only zeros", () => {
    expect(
      projectionFromProj4(
        "+proj=utm +zone=33 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0",
      ),
    ).toEqual(utmProjection(33, false));
  });
});

describe("the Baltic grids", () => {
  it("reads LKS-92 / Latvia TM as Mapper does", () => {
    // From a real map (Lauklejas, Latvia): Mapper wrote the reference point both in the grid
    // and in degrees.
    const p = projectionForEpsg(3059);
    expect(p).not.toBeNull();
    const { lat, lng } = unproject(p!, 602999.830365, 284000.169635);
    expect(lat).toBeCloseTo(56.68872276, 7);
    expect(lng).toBeCloseTo(25.68161144, 7);
  });

  it("reads LKS-94 / Lithuania TM", () => {
    // The grid's own origin: the central meridian, 24° E, on the equator, at (500000, 0).
    const p = projectionForEpsg(3346)!;
    expect(p).toMatchObject({
      centralMeridian: 24,
      scaleFactor: 0.9998,
      falseEasting: 500000,
    });
    const { lat, lng } = unproject(p, 500000, 0);
    expect(lat).toBeCloseTo(0, 9);
    expect(lng).toBeCloseTo(24, 9);
  });
});

describe("more grids used for orienteering maps", () => {
  // [EPSG, latitude, longitude, easting, northing], computed with PROJ 9 (pyproj).
  const vectors: [number, number, number, number, number][] = [
    [2180, 52.23, 21.01, 637231.09, 486786.394],
    [2176, 51.1, 15.2, 5514008.25, 5662793.606],
    [2177, 50.06, 18.5, 6535800.407, 5547213.43],
    [2178, 52.4, 21.2, 7513611.787, 5807423.627],
    [2179, 53.1, 23.9, 8493302.316, 5885300.568],
    [2157, 53.35, -6.26, 715845.936, 734720.331],
    [2193, -41.29, 174.78, 1749045.803, 5427521.383],
    // ETRS89 / Portugal TM06: origin inside the country, so coordinates go negative.
    [3763, 38.72, -9.14, -87567.123, -104793.555],
    [3763, 41.15, -8.61, -40032.33, 164645.952],
    [3763, 37.02, -7.93, 18074.287, -293945.453],
    [3763, 41.81, -6.76, 114102.097, 238749.616],
    [28355, -37.81, 144.96, 320422.82, 5813305.223],
    [28350, -31.95, 115.86, 392259.362, 6464539.164],
    [7855, -37.81, 144.96, 320422.82, 5813305.223],
    [7856, -33.87, 151.21, 334435.706, 6250816.398],
    [25832, 55.68, 12.57, 724436.415, 6176243.255],
    [3059, 56.95, 24.1, 506082.931, 311824.626],
    [3346, 54.69, 25.28, 582524.028, 6062260.637],
    // NAD83: UTM and Canada's MTM, in its several realisations.
    [26910, 49.28, -123.12, 491272.204, 5458589.738],
    [26918, 45.5, -73.57, 611721.14, 5039491.007],
    [2959, 45.42, -75.7, 445233.863, 5029847.094],
    [2955, 51.05, -114.07, 705357.166, 5659470.216],
    [3159, 48.38, -89.25, 777649.463, 5365334.069],
    [3158, 49.9, -97.14, 633573.081, 5529171.035],
    [3761, 47.56, -52.71, 371362.514, 5268814.773],
    [22717, 43.65, -79.38, 630643.985, 4834275.332],
    [6347, 40.71, -74.0, 584469.716, 4507045.933],
    [3717, 47.6, -122.33, 550364.002, 5272060.9],
    [3372, 52.9, 172.9, 627797.759, 5862836.769],
    [32188, 45.5, -73.57, 299329.483, 5040011.042],
    [2950, 45.5, -73.57, 299329.483, 5040011.042],
    [2952, 43.65, -79.38, 314480.174, 4834457.784],
    [26891, 42.9, -82.4, 312966.491, 4751140.398],
    [26898, 47.56, -52.71, 326622.538, 5269019.543],
    [32192, 46.5, -81.0, 304800.0, 5151148.861],
  ];

  it.each(vectors)(
    "EPSG:%i lands where PROJ has it",
    (code, lat, lng, e, n) => {
      const p = projectionForEpsg(code);
      expect(p).not.toBeNull();
      expect(metersApart(unproject(p!, e, n), { lat, lng })).toBeLessThan(0.1);
    },
  );

  it("reads OCAD's numbers for these grids, as Mapper does", () => {
    const pairs: [number, number][] = [
      [28000, 3059],
      [26000, 3346],
      [48001, 2180],
      [48002, 2176],
      [48005, 2179],
      [9003, 2157],
      [19000, 2193],
      [20001, 28348],
      [20011, 28358],
      [20016, 7849],
      [20023, 7856],
      [8006, 25831],
      [8008, 25833],
      [62001, 26901],
      [62002, 26902],
      [62004, 26903],
      [62011, 26910],
      [62019, 26918],
      [62024, 26923],
      [63001, 25828],
      [63011, 25838],
    ];
    for (const [ocad, epsg] of pairs) {
      expect(projectionForOcadGrid(ocad), `OCAD ${ocad}`).toEqual(
        projectionForEpsg(epsg),
      );
      expect(projectionForOcadGrid(ocad), `OCAD ${ocad}`).not.toBeNull();
    }
  });

  it("has no NAD83 zone for the number OCAD skips, or past the last one", () => {
    for (const grid of [62000, 62003, 62025, 63012])
      expect(projectionForOcadGrid(grid)).toBeNull();
  });

  it("reads NAD83 in a PROJ.4 string, but not NAD27", () => {
    expect(projectionFromProj4("+proj=utm +zone=18 +datum=NAD83")).toEqual(
      utmProjection(18, false),
    );
    expect(projectionFromProj4("+init=epsg:26918")).toEqual(
      utmProjection(18, false),
    );
    // NAD27 lies tens to hundreds of metres away. EPSG:26718 is NAD27 / UTM 18N.
    expect(projectionFromProj4("+proj=utm +zone=18 +datum=NAD27")).toBeNull();
    expect(projectionForEpsg(26718)).toBeNull();
  });

  it("does not take the codes next to the NAD83 runs", () => {
    for (const code of [
      26900, 26924, 2953, 2954, 2963, 3161, 3762, 22206, 22223, 22506, 32180,
      32198, 22647,
    ])
      expect(projectionForEpsg(code), `EPSG:${code}`).toBeNull();
  });
});

describe("a .prj file's grid", () => {
  // As PROJ writes EPSG:25832 and EPSG:32618, in Esri's form and as WKT 2.
  const UTM32_ESRI = 'PROJCS["ETRS_1989_UTM_Zone_32N",GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",9.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]'; // prettier-ignore
  const UTM18_WKT2 = 'PROJCRS["WGS 84 / UTM zone 18N",BASEGEOGCRS["WGS 84",ENSEMBLE["World Geodetic System 1984 ensemble",MEMBER["World Geodetic System 1984 (Transit)"],MEMBER["World Geodetic System 1984 (G730)"],MEMBER["World Geodetic System 1984 (G873)"],MEMBER["World Geodetic System 1984 (G1150)"],MEMBER["World Geodetic System 1984 (G1674)"],MEMBER["World Geodetic System 1984 (G1762)"],MEMBER["World Geodetic System 1984 (G2139)"],MEMBER["World Geodetic System 1984 (G2296)"],ELLIPSOID["WGS 84",6378137,298.257223563,LENGTHUNIT["metre",1]],ENSEMBLEACCURACY[2.0]],PRIMEM["Greenwich",0,ANGLEUNIT["degree",0.0174532925199433]],ID["EPSG",4326]],CONVERSION["UTM zone 18N",METHOD["Transverse Mercator",ID["EPSG",9807]],PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8801]],PARAMETER["Longitude of natural origin",-75,ANGLEUNIT["degree",0.0174532925199433],ID["EPSG",8802]],PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1],ID["EPSG",8805]],PARAMETER["False easting",500000,LENGTHUNIT["metre",1],ID["EPSG",8806]],PARAMETER["False northing",0,LENGTHUNIT["metre",1],ID["EPSG",8807]]],CS[Cartesian,2],AXIS["(E)",east,ORDER[1],LENGTHUNIT["metre",1]],AXIS["(N)",north,ORDER[2],LENGTHUNIT["metre",1]],USAGE[SCOPE["Navigation and medium accuracy spatial referencing."],AREA["Between 78°W and 72°W, northern hemisphere between equator and 84°N, onshore and offshore. Bahamas. Canada - Nunavut; Ontario; Quebec. Colombia. Cuba. Ecuador. Greenland. Haiti. Jamaica. Panama. Turks and Caicos Islands. United States (USA). Venezuela."],BBOX[0,-78,84,-72]],ID["EPSG",32618]]'; // prettier-ignore
  const RT90 = 'PROJCS["RT90_25_gon_V",GEOGCS["GCS_RT_1990",DATUM["D_RT_1990",SPHEROID["Bessel_1841",6377397.155,299.1528128]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",1500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",15.8082777777778],PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]'; // prettier-ignore
  const NEW_YORK_FEET = 'PROJCS["NAD_1983_StatePlane_New_York_Long_Island_FIPS_3104_Feet",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Lambert_Conformal_Conic"],PARAMETER["False_Easting",984250.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-74.0],PARAMETER["Standard_Parallel_1",41.0333333333333],PARAMETER["Standard_Parallel_2",40.6666666666667],PARAMETER["Latitude_Of_Origin",40.1666666666667],UNIT["US survey foot",0.304800609601219]]'; // prettier-ignore

  it("is read in Esri's form and as WKT 2", () => {
    expect(projectionFromWkt(UTM32_ESRI)).toMatchObject({
      centralMeridian: 9,
      scaleFactor: 0.9996,
      falseEasting: 500000,
      falseNorthing: 0,
    });
    expect(projectionFromWkt(UTM18_WKT2)).toEqual(projectionForEpsg(32618));
  });

  it("is null for another datum, another projection, feet and other text", () => {
    expect(projectionFromWkt(RT90)).toBeNull();
    expect(projectionFromWkt(NEW_YORK_FEET)).toBeNull();
    expect(projectionFromWkt(UTM32_ESRI.replace('UNIT["Meter",1.0]', 'UNIT["Foot",0.3048]'))).toBeNull();
    expect(projectionFromWkt(UTM32_ESRI.replace('PRIMEM["Greenwich",0.0]', 'PRIMEM["Paris",2.337]'))).toBeNull();
    expect(projectionFromWkt("EPSG:25832")).toBeNull();
    expect(projectionFromWkt("")).toBeNull();
  });

  it("is read back as it was written", () => {
    for (const code of [3006, 3067, 32618, 32733, 32188, 2157, 3763]) {
      const grid = projectionForEpsg(code)!;
      expect(projectionFromWkt(projectionToWkt(grid, "Grid"))).toEqual(grid);
    }
  });
});
