import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { renderOmap } from "./omap.js";

/** The tests run without a DOM, so the file gets a parser of its own. */
const parse = (xml: string) =>
  new DOMParser().parseFromString(
    xml,
    "application/xml",
  ) as unknown as Document;

/**
 * A small map in the format's own shape: the colour table first, then the
 * symbol set inside the `<barrier>` Mapper always puts around it, and last
 * the objects. Colour 0 is on top, colour 1 below.
 */
function omap(body: {
  colors?: string;
  symbols: string;
  objects: string;
  scale?: number;
  georeferencing?: string;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">
<georeferencing scale="${body.scale ?? 10000}"${body.georeferencing === undefined ? "/>" : `>${body.georeferencing}</georeferencing>`}
<colors count="2">
${
  body.colors ??
  `<color priority="0" name="Svart" c="0" m="0" y="0" k="1"><rgb method="cmyk" r="0" g="0" b="0"/></color>
<color priority="1" name="Gul" c="0" m="0.27" y="0.79" k="0"><rgb method="cmyk" r="1" g="0.8" b="0.2"/></color>`
}
</colors>
<barrier version="6" required="0.6.0">
<symbols count="9">${body.symbols}</symbols>
<parts count="1" current="0"><part name="del"><objects count="9">${body.objects}</objects></part></parts>
</barrier>
</map>`;
}

const line = (color: number, width: number, extra = "") =>
  `<symbol type="2"><line_symbol color="${color}" line_width="${width}" join_style="0" cap_style="0"${extra}/></symbol>`;

const area = (color: number, inner = "") =>
  `<symbol type="4"><area_symbol inner_color="${color}" patterns="0">${inner}</area_symbol></symbol>`;

const render = (xml: string) => renderOmap(parse(xml));

describe("renderOmap", () => {
  it("keeps the file's own Y direction", () => {
    // Mapper coordinates already point down, like the screen's. Flipping
    // them mirrors the map; that was the bug this file once had.
    const { innerMarkup, viewBox } = render(
      omap({
        symbols: line(0, 100),
        objects: `<object type="1" symbol="0"><coords count="2">0 0;1000 2000;</coords></object>`,
      }),
    );
    expect(innerMarkup).toContain(`d="M 0 0 L 1000 2000"`);
    expect(viewBox).toBe("0 0 1000 2000");
  });

  it("reads colors from the priority attribute", () => {
    // The symbols refer to the colour's `priority`; reading the wrong
    // attribute leaves every lookup empty and the whole map unpainted.
    const { innerMarkup } = render(
      omap({
        symbols: area(1),
        objects: `<object type="1" symbol="0"><coords count="4">0 0;10 0;10 10;0 0 2;</coords></object>`,
      }),
    );
    // The yellow is converted from CMYK, not from the file's own RGB values.
    expect(innerMarkup).toContain(`fill="rgb(250, 178, 47)"`);
  });

  it("keeps an RGB color the file defines in RGB", () => {
    const { innerMarkup } = render(
      omap({
        colors: `<color priority="0" name="Egen"><rgb method="rgb" r="0.2" g="0.4" b="0.6"/></color>`,
        symbols: area(0),
        objects: `<object type="1" symbol="0"><coords count="4">0 0;10 0;10 10;0 0 2;</coords></object>`,
      }),
    );
    expect(innerMarkup).toContain(`fill="rgb(51, 102, 153)"`);
  });

  it("paints in the color table's order, frontmost color last", () => {
    // Colour 0 is first in the file and must be drawn last, whatever order
    // the objects are in.
    const { innerMarkup } = render(
      omap({
        symbols: `${line(0, 100)}${line(1, 100)}`,
        objects:
          `<object type="1" symbol="0"><coords count="2">0 0;10 10;</coords></object>` +
          `<object type="1" symbol="1"><coords count="2">20 20;30 30;</coords></object>`,
      }),
    );
    expect(innerMarkup.indexOf("rgb(250, 178, 47)")).toBeLessThan(
      innerMarkup.indexOf("rgb(35, 34, 38)"),
    );
  });

  it("skips objects whose symbol is hidden", () => {
    const { innerMarkup } = render(
      omap({
        symbols: `<symbol type="2" is_hidden="true"><line_symbol color="0" line_width="100"/></symbol>`,
        objects: `<object type="1" symbol="0"><coords count="2">0 0;10 10;</coords></object>`,
      }),
    );
    expect(innerMarkup).toBe("");
  });

  it("follows the curve, hole and close flags", () => {
    const { innerMarkup } = render(
      omap({
        symbols: area(0),
        objects:
          `<object type="1" symbol="0"><coords count="9">` +
          // Outer ring: a Bezier and a straight line back.
          `0 0 1;10 0;20 0;30 0;0 0 18;` +
          // Hole: a small ring of its own after the hole point.
          `5 5;8 5;5 8;5 5 2;` +
          `</coords></object>`,
      }),
    );
    expect(innerMarkup).toContain(
      `d="M 0 0 C 10 0 20 0 30 0 L 0 0 Z M 5 5 L 8 5 L 5 8 L 5 5 Z"`,
    );
    // The hole is cut out, not filled.
    expect(innerMarkup).toContain(`fill-rule="evenodd"`);
  });

  it("gives a dashed line its dash pattern", () => {
    const { innerMarkup } = render(
      omap({
        symbols: line(
          0,
          100,
          ` dashed="true" dash_length="400" break_length="100"`,
        ),
        objects: `<object type="1" symbol="0"><coords count="2">0 0;1900 0;</coords></object>`,
      }),
    );
    expect(innerMarkup).toContain(
      `d="M 0 0 L 400 0 M 500 0 L 900 0 M 1000 0 L 1400 0 M 1500 0 L 1900 0"`,
    );
  });

  it("centres a dash on a dash point", () => {
    const { innerMarkup } = render(
      omap({
        symbols: line(0, 100, ` dashed="true" dash_length="400" break_length="100"`),
        objects: `<object type="1" symbol="0"><coords count="3">0 0;700 0 32;700 1200;</coords></object>`,
      }),
    );
    // One dash goes round the corner, half of it on each side.
    expect(innerMarkup).toContain(`M 500 0 L 700 0 L 700 200`);
  });

  const tag = (rotatable = true) =>
    `<symbol type="1"><point_symbol${rotatable ? ` rotatable="true"` : ""} inner_radius="0" inner_color="-1" outer_width="0" outer_color="-1" elements="1">` +
    `<element><symbol type="2"><line_symbol color="0" line_width="50"/></symbol>` +
    `<object type="1"><coords count="2">0 0;0 100;</coords></object></element></point_symbol></symbol>`;
  const withSymbol = (attrs: string, inner: string, coords: string) =>
    render(
      omap({
        symbols: `<symbol type="2"><line_symbol color="0" line_width="100" ${attrs}>${inner}</line_symbol></symbol>`,
        objects: `<object type="1" symbol="0"><coords>${coords}</coords></object>`,
      }),
    ).innerMarkup;

  it("repeats the mid symbol along a line, turned with it, as one path", () => {
    const svg = withSymbol(
      `segment_length="400" end_length="100" mid_symbols_per_spot="1"`,
      `<mid_symbol>${tag()}</mid_symbol>`,
      "0 0;0 1000;",
    );
    // The line runs down the page: the tags point to its right, that is, −x.
    expect(svg).toContain(
      `d="M 0 100 L -100 100 M 0 500 L -100 500 M 0 900 L -100 900"`,
    );
  });

  it("leaves a mid symbol that does not turn upright", () => {
    const svg = withSymbol(
      `segment_length="400" end_length="500" mid_symbols_per_spot="1"`,
      `<mid_symbol>${tag(false)}</mid_symbol>`,
      "0 0;0 1000;",
    );
    expect(svg).toContain(`d="M 0 500 L 0 600"`);
  });

  it("puts mid symbols in the gaps of a dashed line when told to", () => {
    const svg = withSymbol(
      `dashed="true" dash_length="400" break_length="200" mid_symbols_per_spot="1" mid_symbol_placement="2"`,
      `<mid_symbol>${tag()}</mid_symbol>`,
      "0 0;1000 0;",
    );
    expect(svg).toContain(`d="M 500 0 L 500 100"`);
  });

  it("draws the dash symbol at dash points, square to the bend", () => {
    const svg = withSymbol(
      `scale_dash_symbol="false"`,
      `<dash_symbol>${tag()}</dash_symbol>`,
      "0 0;1000 0 32;1000 1000;",
    );
    expect(svg).toContain(`d="M 1000 0 L 929.29 70.71"`);
  });

  it("draws pointed ends as shapes outside the shortened line", () => {
    const svg = withSymbol(
      `cap_style="3" start_offset="200" end_offset="300"`,
      "",
      "0 0;1000 0;",
    );
    expect(svg).toContain(`d="M 200 0 L 700 0"`);
    expect(svg).toMatch(/d="M 0 0 [^"]*L 200 50 [^"]*Z/);
  });

  it("keeps a border at its distance round a sharp corner", () => {
    const svg = withSymbol(
      `join_style="1"`,
      `<borders><border color="0" width="20" shift="10"/></borders>`,
      "0 0;1000 0;1000 100;",
    );
    expect(svg).toContain(`d="M 0 60 L 940 60 L 940 100"`);
    expect(svg).toContain(`d="M 0 -60 L 1060 -60 L 1060 100"`);
  });

  it("draws a double line's borders on both sides of it", () => {
    const { innerMarkup } = render(
      omap({
        symbols:
          `<symbol type="2"><line_symbol color="1" line_width="200" join_style="0" cap_style="0">` +
          `<borders><border color="0" width="50" shift="100"/></borders>` +
          `</line_symbol></symbol>`,
        objects: `<object type="1" symbol="0"><coords count="2">0 0;1000 0;</coords></object>`,
      }),
    );
    // The line runs along X. As in Mapper, the shift is counted from the line's
    // edge, half its 200 units out, so the borders run 200 units above and below.
    expect(innerMarkup).toContain(`d="M 0 -200 L 1000 -200"`);
    expect(innerMarkup).toContain(`d="M 0 200 L 1000 200"`);
    expect(innerMarkup).toContain(`d="M 0 0 L 1000 0"`);
  });

  it("draws a line's start and end symbols turned along it, as a tunnel's ends", () => {
    const tick = (x: number) =>
      `<point_symbol rotatable="true" inner_radius="0" inner_color="-1" outer_width="0" outer_color="-1" elements="1">` +
      `<element><symbol type="2"><line_symbol color="0" line_width="50"/></symbol>` +
      `<object type="1"><coords count="2">0 0;${x} -300;</coords></object></element></point_symbol>`;
    const { innerMarkup } = render(
      omap({
        symbols:
          `<symbol type="2"><line_symbol color="0" line_width="100">` +
          `<start_symbol><symbol type="1">${tick(-200)}</symbol></start_symbol>` +
          `<end_symbol><symbol type="1">${tick(200)}</symbol></end_symbol>` +
          `</line_symbol></symbol>`,
        objects: `<object type="1" symbol="0"><coords count="2">0 0;0 1000;</coords></object>`,
      }),
    );
    // The line runs down the page (along +Y): a quarter turn clockwise on screen.
    expect(innerMarkup).toContain(`transform="translate(0, 0) rotate(90)"`);
    expect(innerMarkup).toContain(`transform="translate(0, 1000) rotate(90)"`);
    expect(innerMarkup).toContain(`d="M 0 0 L -200 -300"`);
    expect(innerMarkup).toContain(`d="M 0 0 L 200 -300"`);
  });

  it("turns a point symbol's graphics with the object's rotation", () => {
    const { innerMarkup } = render(
      omap({
        symbols:
          `<symbol type="1"><point_symbol inner_radius="0" inner_color="-1" outer_width="0" outer_color="-1" elements="1">` +
          `<element><symbol type="2"><line_symbol color="0" line_width="50" join_style="0" cap_style="0"/></symbol>` +
          `<object type="1"><coords count="2">0 -300;0 0;</coords></object></element>` +
          `</point_symbol></symbol>`,
        objects: `<object type="0" symbol="0" rotation="1.5707963"><coords count="1">400 700;</coords></object>`,
      }),
    );
    // A quarter turn anticlockwise on screen, so a negative angle for SVG.
    expect(innerMarkup).toContain(
      `transform="translate(400, 700) rotate(-90)"`,
    );
    expect(innerMarkup).toContain(`d="M 0 -300 L 0 0"`);
  });

  it("defines an area pattern once however many objects use it", () => {
    const { innerMarkup } = render(
      omap({
        symbols: area(
          -1,
          `<pattern type="1" angle="0" line_spacing="500" line_offset="0" color="1" line_width="60"/>`,
        ),
        objects:
          `<object type="1" symbol="0"><coords count="4">0 0;10 0;10 10;0 0 2;</coords></object>` +
          `<object type="1" symbol="0"><coords count="4">20 20;30 20;30 30;20 20 2;</coords></object>`,
      }),
    );
    expect(innerMarkup.match(/<pattern /g)).toHaveLength(1);
    expect(innerMarkup.match(/url\(#omap-pattern-0-0\)/g)).toHaveLength(2);
  });

  it("places a text object with its font, color and alignment", () => {
    const { innerMarkup } = render(
      omap({
        symbols: `<symbol type="8"><text_symbol><font family="Arial" size="2000"/><text color="0" line_spacing="1"/></text_symbol></symbol>`,
        objects: `<object type="4" symbol="0" h_align="1" v_align="0"><coords count="1">100 200;</coords><text>Berget</text></object>`,
      }),
    );
    expect(innerMarkup).toContain(`font-family="Arial"`);
    expect(innerMarkup).toContain(`font-size="2000"`);
    expect(innerMarkup).toContain(`text-anchor="middle"`);
    expect(innerMarkup).toContain(`>Berget</tspan>`);
  });

  it("reads the scale, and falls back when the file's is nonsense", () => {
    const good = render(omap({ symbols: "", objects: "", scale: 7500 }));
    expect(good).toMatchObject({
      scale: 7500,
      scaleFromFile: true,
      metersPerUnit: 0.0075,
    });

    const bad = render(omap({ symbols: "", objects: "", scale: 0 }));
    expect(bad).toMatchObject({ scale: 15000, scaleFromFile: false });
  });
});

describe("the georeference", () => {
  /** SWEREF 99 TM and a reference point that the file also gives in
   * degrees, as in a real map. */
  const sweref =
    `<projected_crs id="EPSG"><spec language="PROJ.4">+init=epsg:3006</spec>` +
    `<parameter>3006</parameter><ref_point x="610000" y="6799000"/></projected_crs>`;

  it("reads the projection, reference point and rotation", () => {
    const { georef } = render(
      omap({ symbols: "", objects: "", scale: 5000, georeferencing: sweref }),
    );
    expect(georef).toMatchObject({
      easting: 610000,
      northing: 6799000,
      grivationDeg: 0,
      projection: {
        centralMeridian: 15,
        scaleFactor: 0.9996,
        falseEasting: 500000,
      },
    });
  });

  it("moves the origin when the reference point is not there", () => {
    // The reference point is 1 mm east and 2 mm south of the map's origin on
    // paper (the map's y points down). Mapper writes this point in millimetres
    // (`MapCoord::x()`), unlike the objects, which are in 1/1000 mm. At
    // 1:5 000 that is 5 m east and 10 m south; the origin thus lies 5 m west
    // and 10 m north of the reference point.
    const { georef } = render(
      omap({
        symbols: "",
        objects: "",
        scale: 5000,
        georeferencing: `<ref_point x="1" y="2"/>${sweref}`,
      }),
    );
    expect(georef?.easting).toBeCloseTo(610000 - 5, 6);
    expect(georef?.northing).toBeCloseTo(6799000 + 10, 6);
  });

  it("reads a reference point with decimals in millimetres, as in a real map", () => {
    // Mohed, 1:15 000: the reference point at (7.143, 125.473) mm. Read as 1/1000 mm the map
    // landed almost 2 km off; in millimetres its roads lie on OpenStreetMap's.
    const { georef } = render(
      omap({
        symbols: "",
        objects: "",
        scale: 15000,
        georeferencing: `<ref_point x="7.143" y="125.473"/>${sweref}`,
      }),
    );
    expect(georef?.easting).toBeCloseTo(610000 - 7.143 * 15, 6);
    expect(georef?.northing).toBeCloseTo(6799000 + 125.473 * 15, 6);
  });

  it("reads Portugal's PT-TM06, where a map in Lisbon has negative coordinates", () => {
    const { georef } = render(
      omap({
        symbols: "",
        objects: "",
        scale: 10000,
        georeferencing:
          `<projected_crs id="EPSG"><spec language="PROJ.4">+init=epsg:3763</spec>` +
          `<parameter>3763</parameter><ref_point x="-87567.123" y="-104793.555"/></projected_crs>`,
      }),
    );
    expect(georef).toMatchObject({
      easting: -87567.123,
      northing: -104793.555,
      projection: { centralMeridian: -8.133108333333333, falseEasting: 0, scaleFactor: 1 },
    });
  });

  it("gives nothing for a map without a georeference, or for a grid it does not convert", () => {
    expect(render(omap({ symbols: "", objects: "" })).georef).toBeNull();
    expect(
      render(
        omap({
          symbols: "",
          objects: "",
          georeferencing:
            `<projected_crs id="EPSG"><parameter>27700</parameter>` +
            `<ref_point x="0" y="0"/></projected_crs>`,
        }),
      ).georef,
    ).toBeNull();
  });
});
