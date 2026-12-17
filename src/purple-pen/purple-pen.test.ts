import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { isForkedCourse } from "../courses.js";
import { FormatError } from "../errors.js";
import { parseXml } from "../test-xml.js";
import { looksLikePurplePen, readPurplePen } from "./purple-pen.js";

const read = (xml: string) => readPurplePen(xml, { parseXml });

// A small hand-written file in the shape Purple Pen writes. Map scale 1:10 000, so 1 mm
// on the map is 10 m on the ground.
const PPEN = `<?xml version="1.0" encoding="utf-8"?>
<course-scribe-event>
  <event id="1">
    <title>Vårspringet</title>
    <map kind="OCAD" scale="10000" absolute-path="C:\\Kartor\\karta.ocd">..\\Kartor\\karta.ocd</map>
  </event>
  <control id="1" kind="start"><location x="0" y="0" /></control>
  <control id="2" kind="normal"><code>31</code><location x="30" y="40" /></control>
  <control id="3" kind="crossing-point"><location x="30" y="20" /></control>
  <control id="4" kind="finish"><location x="30" y="0" /></control>
  <control id="5" kind="map-issue"><location x="-5" y="0" /></control>
  <control id="6" kind="normal"><code>32</code><location x="10" y="10" /></control>
  <course id="1" kind="normal" order="1">
    <name>Bana 1</name>
    <first course-control="1" />
    <options print-scale="10000" climb="25" />
  </course>
  <course id="2" kind="score" order="2">
    <name>Poäng</name>
    <first course-control="10" />
    <options print-scale="10000" climb="-1" course-length="1500" />
  </course>
  <course id="3" kind="normal" order="3">
    <name>Gafflad</name>
    <first course-control="20" />
    <options print-scale="10000" />
  </course>
  <course-control id="1" control="1"><next course-control="2" /></course-control>
  <course-control id="2" control="2"><next course-control="3" /></course-control>
  <course-control id="3" control="3"><next course-control="4" /></course-control>
  <course-control id="4" control="4" />
  <course-control id="10" control="1"><next course-control="11" /></course-control>
  <course-control id="11" control="2" points="20"><next course-control="12" /></course-control>
  <course-control id="12" control="4" />
  <course-control id="20" control="1"><next course-control="21" /></course-control>
  <course-control id="21" control="2" variation="fork" variation-end="23">
    <next course-control="23" />
    <variation course-control="21" />
    <variation course-control="22" />
  </course-control>
  <course-control id="22" control="6" variation="fork" variation-end="23">
    <next course-control="23" />
  </course-control>
  <course-control id="23" control="4" />
</course-scribe-event>`;

describe("readPurplePen", () => {
  const set = read(PPEN);

  it("reads title, map, scale and the points, skipping map issue points", () => {
    expect(set.title).toBe("Vårspringet");
    expect(set.mapFileName).toBe("karta.ocd");
    expect(set.map).toEqual({ scale: 10000, metersPerUnit: 10 });
    expect(set.controls.map((c) => c.kind)).toEqual(["start", "control", "crossing", "finish", "control"]);
    // Purple Pen counts y upwards; the exchange rule is y downwards.
    expect(set.controls.find((c) => c.id === "2")).toEqual({ id: "2", kind: "control", codes: [31], x: 30, y: -40 });
    expect(set.controls[0]).toMatchObject({ kind: "start", label: "S", codes: [] });
  });

  it("follows the course from start to finish and computes the length", () => {
    expect(set.courses[0]).toEqual({
      id: "1",
      name: "Bana 1",
      order: "fixed",
      controls: ["1", "2", "3", "4"],
      // Legs of 50 + 20 + 20 mm = 90 mm, which is 900 m at 1:10 000.
      lengthMeters: 900,
      climbMeters: 25,
    });
  });

  it("marks score courses with their points and uses a typed-in length; climb -1 means none", () => {
    expect(set.courses[1]).toEqual({
      id: "2",
      name: "Poäng",
      order: "free",
      controls: ["1", "2", "4"],
      lengthMeters: 1500,
      scores: { "2": 20 },
    });
  });

  it("reads forked courses along the first variation and says so", () => {
    expect(set.courses[2]).toMatchObject({ controls: ["1", "2", "4"], partlyRead: true });
    expect(set.courses.map((c) => isForkedCourse(set, c))).toEqual([false, false, true]);
  });

  it("stops at a chain that loops instead of hanging", () => {
    const looped = read(
      PPEN.replace('<course-control id="4" control="4" />', '<course-control id="4" control="4"><next course-control="1" /></course-control>'),
    );
    expect(looped.courses[0]!.controls).toEqual(["1", "2", "3", "4"]);
  });

  it("reads the fixture shared with the apps, courses in their order", () => {
    const fixture = read(readFileSync(new URL("../../test/fixtures/courses/bana.ppen", import.meta.url), "utf8"));
    expect(fixture.mapFileName).toBe("karta.omap");
    expect(fixture.courses.map((c) => [c.name, c.order, isForkedCourse(fixture, c)])).toEqual([
      ["Kort", "fixed", false],
      ["Gafflad", "fixed", true],
      ["Poäng", "free", false],
    ]);
    expect(fixture.courses[2]!.scores).toEqual({ "2": 10, "3": 20 });
  });

  it("recognises Purple Pen files and refuses others by code", () => {
    expect(looksLikePurplePen(PPEN)).toBe(true);
    expect(looksLikePurplePen("<CourseData/>")).toBe(false);
    const codeOf = (xml: string) => {
      try {
        read(xml);
      } catch (e) {
        return e instanceof FormatError ? e.code : "other";
      }
      return "none";
    };
    expect(codeOf("<other/>")).toBe("wrong-format");
    expect(codeOf("<course-scribe-event/>")).toBe("empty");
    expect(codeOf("<course-scribe-event><broken")).toBe("unreadable");
  });

  it("reads a file of start points only when asked, with the starts' names", () => {
    const starts = `<?xml version="1.0" encoding="utf-8"?>
<course-scribe-event>
  <event id="1"><title>Watopia</title><map kind="OCAD" scale="4000">watopia.omap</map></event>
  <control id="1" kind="start"><code>Volcano Circuit</code><location x="10" y="-20" /></control>
  <control id="2" kind="start"><location x="30" y="40" /></control>
</course-scribe-event>`;
    expect(() => read(starts)).toThrow(FormatError);
    const set = readPurplePen(starts, { parseXml, allowNoCourses: true });
    expect(set.courses).toEqual([]);
    expect(set.controls.map((c) => [c.kind, c.label, c.x, c.y])).toEqual([
      ["start", "Volcano Circuit", 10, 20],
      ["start", "S", 30, -40],
    ]);
  });
  it("reads the special objects: drawings with their colours, texts, points and courses", () => {
    const drawn = `<?xml version="1.0" encoding="utf-8"?>
<course-scribe-event>
  <event id="1"><title>Ritat</title><map kind="OCAD" scale="10000">karta.ocd</map></event>
  <control id="1" kind="start"><location x="0" y="0" /></control>
  <course id="1" kind="normal" order="1"><name>A</name><first course-control="1" /></course>
  <course id="2" kind="normal" order="2"><name>Bara ritat</name></course>
  <course-control id="1" control="1" />
  <special-object id="1" kind="line">
    <appearance line-kind="single" color="0.00,1.00,1.00,0.00" line-width="0.35" />
    <location x="1" y="2" /><location x="3" y="4" /><location x="5" y="2" />
    <courses all="true" />
  </special-object>
  <special-object id="2" kind="line">
    <appearance line-kind="dashed" color="purple" line-width="0.5" gap-size="0.4" dash-size="1.5" />
    <location x="0" y="0" /><location x="10" y="0" />
    <courses><course course="2" /></courses>
  </special-object>
  <special-object id="3" kind="rectangle">
    <appearance line-kind="double" color="black" line-width="0.2" gap-size="0.3" corner-radius="1" />
    <location x="0" y="10" /><location x="20" y="0" />
    <courses all="true" />
  </special-object>
  <special-object id="4" kind="text">
    <text>Rekat</text>
    <font name="Roboto" bold="true" italic="false" />
    <appearance color="1.00,0.00,1.00,0.00" />
    <location x="-10" y="20" /><location x="5" y="14" />
    <courses all="true" />
  </special-object>
  <special-object id="5" kind="text">
    <text>$(CourseName)</text>
    <font name="Arial" bold="false" italic="false" />
    <appearance color="purple" />
    <location x="0" y="30" /><location x="10" y="25" />
    <courses><course course="1" /><course course="2" /></courses>
  </special-object>
  <special-object id="6" kind="water"><location x="7" y="-8" /><courses all="true" /></special-object>
  <special-object id="7" kind="optional-crossing-point" orientation="45">
    <location x="1" y="1" /><courses all="true" />
  </special-object>
  <special-object id="8" kind="image"><location x="0" y="0" /><location x="1" y="1" /></special-object>
  <special-object id="9" kind="dangerous-area">
    <location x="0" y="0" /><location x="4" y="0" /><location x="4" y="4" />
    <courses all="true" />
  </special-object>
</course-scribe-event>`;
    const set = read(drawn);
    // A course with nothing but drawings is still a course.
    expect(set.courses.map((c) => [c.id, c.name, c.controls])).toEqual([
      ["1", "A", ["1"]],
      ["2", "Bara ritat", []],
    ]);
    expect(set.specials).toEqual([
      {
        kind: "line",
        points: [
          { x: 1, y: -2 },
          { x: 3, y: -4 },
          { x: 5, y: -2 },
        ],
        color: "#ff0000",
        lineWidth: 0.35,
        lineKind: "single",
      },
      {
        kind: "line",
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        lineWidth: 0.5,
        lineKind: "dashed",
        gapSize: 0.4,
        dashSize: 1.5,
        courses: ["2"],
      },
      {
        kind: "rectangle",
        points: [
          { x: 0, y: -10 },
          { x: 20, y: 0 },
        ],
        color: "#000000",
        lineWidth: 0.2,
        lineKind: "double",
        gapSize: 0.3,
        cornerRadius: 1,
      },
      {
        kind: "text",
        points: [
          { x: -10, y: -20 },
          { x: 5, y: -14 },
        ],
        text: "Rekat",
        font: { name: "Roboto", bold: true, italic: false },
        color: "#00ff00",
      },
      {
        kind: "text",
        points: [
          { x: 0, y: -30 },
          { x: 10, y: -25 },
        ],
        text: "$(CourseName)",
        field: "course-name",
        font: { name: "Arial", bold: false, italic: false },
        courses: ["1", "2"],
      },
      { kind: "water", points: [{ x: 7, y: 8 }] },
      { kind: "crossing", points: [{ x: 1, y: -1 }], angle: 45 },
      {
        kind: "dangerous",
        points: [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 4, y: -4 },
        ],
      },
    ]);
    expect(read(PPEN).specials).toEqual([]);
  });
});
