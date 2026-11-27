import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { readOmapTemplates } from "./omap-templates.js";
import { readMapFile, readMapPlacement } from "./read-map.js";

const parse = (xml: string) =>
  new DOMParser().parseFromString(xml, "application/xml") as unknown as Document;

/** A 3 × 3 matrix the way Mapper writes it, row by row. */
const matrix = (role: string, v: number[]) =>
  `<matrix role="${role}" n="3" m="3">${v.map((x) => `<element value="${x}"/>`).join("")}</matrix>`;

/**
 * Shaped like a ski-orienteering track layer: the base map (1:15 000) under it,
 * enlarged 1.5 times, and an older map moved aside and hidden. The saved view repeats
 * `<templates>` with a `<ref>` per template.
 */
const SKI_TRACKS = `<?xml version="1.0" encoding="UTF-8"?>
<map xmlns="http://openorienteering.org/apps/mapper/xml/v2" version="9">
<georeferencing scale="10000"><projected_crs id="Local"/></georeferencing>
<colors count="1"><color priority="0" name="Svart" c="0" m="0" y="0" k="1"><rgb method="cmyk" r="0" g="0" b="0"/></color></colors>
<barrier version="6" required="0.6.0">
<symbols count="0"></symbols>
<parts count="1" current="0"><part name="del"><objects count="0"></objects></part></parts>
<templates count="2" first_front_template="2">
<template type="TemplateMap" open="true" name="Base.ocd" path="C:/maps/Base.ocd" relpath="Base.ocd"><transformations adjustment_dirty="true" passpoints="0">
<transformation role="active" x="0" y="0" scale_x="1.5" scale_y="1.5" rotation="0"/>
${matrix("map_to_template", [0.666667, 0, 0, 0, 0.666667, 0, 0, 0, 1])}
${matrix("template_to_map", [1.5, 0, 0, 0, 1.5, 0, 0, 0, 1])}
<matrix role="template_to_map_other" n="0" m="0"/></transformations></template>
<template type="TemplateMap" open="true" name="Old.ocd" path="C:/maps/2014/Old.ocd" relpath="../2014/Old.ocd"><transformations adjustment_dirty="true" passpoints="0">
${matrix("template_to_map", [1, 0, -118.718, 0, 1, -24.298, 0, 0, 1])}
</transformations></template>
<defaults use_meters_per_pixel="true" meters_per_pixel="0" dpi="0" scale="0"/>
</templates>
<view>
<map_view zoom="3.6" position_x="0" position_y="0"><map opacity="1" visible="true"/><templates count="2"><ref template="0" visible="true" opacity="1"/><ref template="1" opacity="0.5"/></templates></map_view>
</view>
</barrier>
</map>`;

describe("readOmapTemplates", () => {
  it("reads each template's file, placement and view", () => {
    const [base, old] = readOmapTemplates(parse(SKI_TRACKS));
    expect(base).toEqual({
      kind: "map",
      type: "TemplateMap",
      name: "Base.ocd",
      path: "C:/maps/Base.ocd",
      relpath: "Base.ocd",
      templateToMap: [1.5, 0, 0, 1.5, 0, 0],
      georeferenced: false,
      front: false,
      visible: true,
      opacity: 1,
    });
    expect(old.relpath).toBe("../2014/Old.ocd");
    expect(old.templateToMap).toEqual([1, 0, 0, 1, -118.718, -24.298]);
    // Mapper leaves `visible` out when the template is hidden.
    expect(old.visible).toBe(false);
    expect(old.opacity).toBe(0.5);
  });

  it("tells templates over the map from those under it", () => {
    const xml = SKI_TRACKS.replace('first_front_template="2"', 'first_front_template="1"');
    expect(readOmapTemplates(parse(xml)).map((t) => t.front)).toEqual([false, true]);
  });

  it("marks images, georeferenced templates and unusable matrices", () => {
    const xml = SKI_TRACKS.replace(
      '<template type="TemplateMap" open="true" name="Old.ocd"',
      '<template type="TemplateImage" georef="true" open="true" name="Old.ocd"',
    ).replace(
      matrix("template_to_map", [1, 0, -118.718, 0, 1, -24.298, 0, 0, 1]),
      matrix("template_to_map", [0, 0, 0, 0, 0, 0, 0, 0, 1]),
    );
    const [, image] = readOmapTemplates(parse(xml));
    expect(image.kind).toBe("image");
    expect(image.georeferenced).toBe(true);
    expect(image.templateToMap).toBeNull();
  });

  it("gives an empty list for a map without templates", () => {
    const xml = SKI_TRACKS.replace(/<templates count="2" first[\s\S]*?<\/templates>/, "");
    expect(readOmapTemplates(parse(xml))).toEqual([]);
  });
});

describe("readMapFile and readMapPlacement", () => {
  const bytes = new TextEncoder().encode(SKI_TRACKS);
  const parseXml = parse;

  it("give the templates of a Mapper map", () => {
    expect(readMapFile(bytes, "Tracks.omap", { parseXml }).templates.map((t) => t.name)).toEqual([
      "Base.ocd",
      "Old.ocd",
    ]);
    expect(readMapPlacement(bytes, "Tracks.omap", { parseXml }).templates).toHaveLength(2);
  });
});
