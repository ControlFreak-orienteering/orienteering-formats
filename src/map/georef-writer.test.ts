import { readFileSync } from "node:fs";
import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";

import {
  withOcadGeoreferencePlace,
  withOmapGeoreferencePlace,
} from "./georef-writer.js";
import { parseOcadFile } from "./ocad/parser.js";
import { renderOmap } from "./omap.js";

const fixture = () => {
  const b = readFileSync("test/fixtures/fixtur-v1.map.ocd");
  return b.buffer.slice(
    b.byteOffset,
    b.byteOffset + b.byteLength,
  ) as ArrayBuffer;
};
const ocadPlace = (bytes: Uint8Array) => {
  const g = parseOcadFile(bytes.buffer.slice(0) as ArrayBuffer).georef!;
  return {
    easting: g.easting,
    northing: g.northing,
    deg: (g.grivationRad * 180) / Math.PI,
  };
};
/** The scale string (record type 1039) in the file, as text. */
const scaleString = (bytes: Uint8Array): string => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let block = v.getUint32(32, true);
  while (block) {
    for (let i = 0; i < 256; i++) {
      const o = block + 4 + i * 16;
      if (v.getInt32(o + 8, true) !== 1039) continue;
      const pos = v.getUint32(o, true);
      let end = pos;
      while (bytes[end]) end++;
      return new TextDecoder().decode(bytes.subarray(pos, end));
    }
    block = v.getUint32(block, true);
  }
  return "";
};

describe("withOcadGeoreferencePlace", () => {
  it("writes the new origin and grivation into the scale string, keeping its other fields", () => {
    const before = fixture();
    const out = withOcadGeoreferencePlace(before, {
      easting: 598059.123,
      northing: 6798846.5,
      grivationDeg: -0.6874,
    });
    expect(ocadPlace(out)).toEqual({
      easting: 598059.123,
      northing: 6798846.5,
      deg: -0.6874,
    });
    expect(scaleString(out)).toBe(
      "\tm10000\tx598059.123\ty6798846.5\ta-0.68740000",
    );
    // The longer string did not fit where it was: it went to the end, and nothing else moved
    // but its entry in the string index (the block at byte 60).
    expect(out.byteLength).toBeGreaterThan(before.byteLength);
    const outside = (b: Uint8Array) => {
      const c = b.slice(0, before.byteLength);
      c.fill(0, 60, 60 + 4 + 256 * 16);
      c.fill(0, 4183, 4183 + 14);
      return c;
    };
    expect(outside(out)).toEqual(outside(new Uint8Array(before)));
    // The drawing reads as before.
    expect(
      parseOcadFile(out.buffer.slice(0) as ArrayBuffer).objects.length,
    ).toBe(parseOcadFile(before).objects.length);
  });

  it("writes a string that fits where it already is", () => {
    const first = withOcadGeoreferencePlace(fixture(), {
      easting: 598059.123,
      northing: 6798846.5,
      grivationDeg: -0.6874,
    });
    const again = withOcadGeoreferencePlace(
      first.buffer.slice(0) as ArrayBuffer,
      {
        easting: 598000,
        northing: 6798800,
        grivationDeg: -1,
      },
    );
    expect(again.byteLength).toBe(first.byteLength);
    expect(scaleString(again)).toBe(
      "\tm10000\tx598000\ty6798800\ta-1.00000000",
    );
  });

  it("refuses a file without a scale string", () => {
    const empty = new Uint8Array(fixture());
    // Point the string index nowhere.
    new DataView(empty.buffer).setUint32(32, 0, true);
    expect(() =>
      withOcadGeoreferencePlace(empty.buffer, {
        easting: 0,
        northing: 0,
        grivationDeg: 0,
      }),
    ).toThrow();
  });
});

const sweref =
  `<projected_crs id="EPSG"><spec language="PROJ.4">+init=epsg:3006</spec>` +
  `<parameter>3006</parameter><ref_point x="610000" y="6799000"/></projected_crs>` +
  `<geographic_crs id="Geographic coordinates"><spec language="PROJ.4">+proj=latlong +datum=WGS84</spec>` +
  `<ref_point_deg lat="61.3" lon="17.2"/></geographic_crs>`;
const omap = (georeferencing: string, attrs = "") =>
  `<?xml version="1.0" encoding="UTF-8"?>
<map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">
<georeferencing scale="15000" grivation="-1.61"${attrs}>${georeferencing}</georeferencing>
<colors count="0"></colors>
<barrier version="6" required="0.6.0"><symbols count="0"></symbols><parts count="1" current="0"><part name="del"><objects count="0"></objects></part></parts></barrier>
</map>`;
const georefOf = (xml: string) =>
  renderOmap(
    new DOMParser().parseFromString(
      xml,
      "application/xml",
    ) as unknown as Document,
  ).georef!;

describe("withOmapGeoreferencePlace", () => {
  const place = { easting: 610016.8, northing: 6799002.5, grivationDeg: -0.7 };

  it("writes the reference point and grivation so that the map's origin lands on the new place", () => {
    const out = withOmapGeoreferencePlace(omap(sweref), place, 0.015);
    const g = georefOf(out);
    expect(g.easting).toBeCloseTo(place.easting, 6);
    expect(g.northing).toBeCloseTo(place.northing, 6);
    expect(g.grivationDeg).toBeCloseTo(-0.7, 9);
  });

  it("keeps the map's own reference point, and moves the projected one around it", () => {
    const xml = omap(`<ref_point x="7.143" y="125.473"/>${sweref}`);
    const out = withOmapGeoreferencePlace(xml, place, 0.015);
    expect(out).toContain('<ref_point x="7.143" y="125.473"/>');
    const g = georefOf(out);
    expect(g.easting).toBeCloseTo(place.easting, 6);
    expect(g.northing).toBeCloseTo(place.northing, 6);
  });

  it("moves the declination as much as the grivation, and the reference point in degrees too", () => {
    const out = withOmapGeoreferencePlace(
      omap(sweref, ' declination="6.5"'),
      place,
      0.015,
    );
    expect(out).toMatch(/declination="7\.41"/);
    expect(out).not.toContain('lat="61.3"');
    expect(out).toMatch(/<ref_point_deg lat="61\.\d+" lon="17\.\d+"\/>/);
  });

  it("refuses a map without a projected reference point", () => {
    expect(() => withOmapGeoreferencePlace(omap(""), place, 0.015)).toThrow();
  });
});
