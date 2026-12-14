/**
 * Frozen test vectors for the course links of virtual controls (orienteering-formats/run).
 *
 * DO NOT CHANGE OR REMOVE THESE VECTORS. ONLY ADD NEW ONES.
 * (The pre-release `#c=` vectors were removed in v0.7.0 together with their support;
 * the format of v0.6.0 is the first one guaranteed.)
 *
 * Each vector is a payload or link that has been released and may be printed as a QR code
 * on a map. Printed codes live for months, so every later release must decode every vector
 * here to exactly the course given. If a vector fails, the change is wrong, not the vector.
 * A new format version, flag or link form gets a new vector here in the release that
 * introduces it.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  decodeRunCourse,
  openCourseId,
  openCourseKey,
  RUN_URL_PREFIX,
  runCourseFromHash,
} from "../dist/run/index.js";

/** The course of the vectors for a course with a fixed order. */
const TESTBANA = Object.freeze({
  v: 1,
  name: "Testbana",
  start: { lat: 61.3, lng: 17.06 },
  controls: [
    { code: 31, lat: 61.3021, lng: 17.0635 },
    { code: 45, lat: 61.3048, lng: 17.0592 },
    { code: 102, lat: 61.3015, lng: 17.055 },
  ],
  finish: { lat: 61.3002, lng: 17.0605 },
  score: null,
});

/** Reads a whole link the way a browser hands the fragment to the runner app. */
const fromLink = (link) => runCourseFromHash(new URL(link).hash);

// Version 1 alphanumeric payload, course with a fixed order (v0.6.0).
test("frozen: v0.6.0 course with a fixed order", () => {
  const payload = "160P61:1E+4G2LD9MDZ/MLX0HBM160GG4AM0ZU0$PL/DUT8EHY0X+0SG080";
  assert.deepEqual(decodeRunCourse(payload), TESTBANA);
  assert.deepEqual(runCourseFromHash(`#${payload}`), TESTBANA);
  assert.equal(RUN_URL_PREFIX, "https://run.controlfreak.se/#");
  assert.deepEqual(fromLink(`https://run.controlfreak.se/#${payload}`), TESTBANA);
});

// Version 1 alphanumeric payload, score course (v0.6.0).
test("frozen: v0.6.0 score course", () => {
  const payload = "560HI1GKF.WMLDE2LDNJDLX0Z/MLX0HBM1601D4JUMG1QQA6$PL/DUI6ECFK+NR/5IUAS";
  const course = {
    v: 1,
    name: "Poängbana",
    start: { lat: 61.3, lng: 17.06 },
    controls: [
      { code: 31, points: 20, lat: 61.3021, lng: 17.0635 },
      { code: 45, points: 30, lat: 61.3048, lng: 17.0592 },
      { code: 102, points: 50, lat: 61.3015, lng: 17.055 },
    ],
    finish: { lat: 61.3002, lng: 17.0605 },
    score: { timeLimitMinutes: 45, penaltyPerMinute: 5 },
  };
  assert.deepEqual(decodeRunCourse(payload), course);
  assert.deepEqual(fromLink(`https://run.controlfreak.se/#${payload}`), course);
});

// Optional fields after the finish (v0.42.0): type 9 with two bytes and type 300 with none,
// on the fixed-order vector, and type 1 with none on the score vector. A reader skips types
// it does not know, so the course is exactly the one without the fields.
test("frozen: v0.42.0 optional fields are skipped", () => {
  assert.deepEqual(
    decodeRunCourse("160P61:1E+4G2LD9MDZ/MLX0HBM160GG4AM0ZU0$PL/DUT8EHY0X+0SG0$41+F0KKS-B0"),
    TESTBANA,
  );
  assert.deepEqual(
    fromLink("https://run.controlfreak.se/#560HI1GKF.WMLDE2LDNJDLX0Z/MLX0HBM1601D4JUMG1QQA6$PL/DUI6ECFK+NR/5IUAS/50"),
    fromLink("https://run.controlfreak.se/#560HI1GKF.WMLDE2LDNJDLX0Z/MLX0HBM1601D4JUMG1QQA6$PL/DUI6ECFK+NR/5IUAS"),
  );
});

// Open course ids on ControlFreak Live (v0.16.0). Pages are named by the id and linked to, so
// the canonical text and the hash must never change.
test("frozen: v0.16.0 open course ids of the v0.6.0 vectors", () => {
  assert.equal(
    openCourseKey(TESTBANA),
    "oc1|f|6130000,1706000|31,6130210,1706350;45,6130480,1705920;102,6130150,1705500|6130020,1706050",
  );
  assert.equal(openCourseId("160P61:1E+4G2LD9MDZ/MLX0HBM160GG4AM0ZU0$PL/DUT8EHY0X+0SG080"), "da32cc979303c9bf");
  assert.equal(
    openCourseId("https://run.controlfreak.se/#560HI1GKF.WMLDE2LDNJDLX0Z/MLX0HBM1601D4JUMG1QQA6$PL/DUI6ECFK+NR/5IUAS"),
    "eaae7f5d0af41b25",
  );
});
