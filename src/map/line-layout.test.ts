import { describe, expect, it } from "vitest";
import {
  layDashes,
  laySymbols,
  measure,
  placeAt,
  runPath,
  slice,
  type DashPattern,
  type Mark,
  type PathPoint,
} from "./line-layout.js";

const dashes: DashPattern = {
  unit: { dashes: [100], gaps: [] },
  gap: 25,
  centreClosure: true,
};

const track = (
  points: [number, number, Mark?][],
  closed = false,
) =>
  measure(
    points.map(([x, y]) => ({ x, y })),
    points.map(([, , mark]) => mark),
    closed,
  );

describe("layDashes", () => {
  it("lets two whole dashes meet at a corner point", () => {
    const { runs } = layDashes(
      track([[0, 0], [475, 0, "corner"], [475, 475]]),
      dashes,
    );
    // Four dashes on each side; the two at the corner are one piece.
    expect(runs).toHaveLength(7);
    expect(runs[3]).toEqual([375, 575]);
  });

  it("centres one dash on a dash point", () => {
    const { runs } = layDashes(
      track([[0, 0], [425, 0, "dash"], [425, 425]]),
      dashes,
    );
    const over = runs.find(([a, b]) => a < 425 && b > 425)!;
    expect(425 - over[0]).toBeCloseTo(over[1] - 425);
    expect(over[1] - over[0]).toBeCloseTo(100);
  });

  it("draws a line too short for a gap whole", () => {
    expect(layDashes(track([[0, 0], [60, 0]]), dashes).runs).toEqual([[0, 60]]);
  });

  it("never leaves the line, and never overlaps, whatever the length", () => {
    for (let length = 1; length < 1200; length += 7) {
      for (const mark of [undefined, "corner", "dash"] as const) {
        const line = track([[0, 0], [length / 3, 0, mark], [length, 0]]);
        const { runs } = layDashes(line, dashes);
        expect(runs[0]![0]).toBeCloseTo(0);
        expect(runs[runs.length - 1]![1]).toBeCloseTo(length);
        for (const [a, b] of runs) expect(b).toBeGreaterThan(a);
        for (let i = 1; i < runs.length; i++)
          expect(runs[i]![0] - runs[i - 1]![1]).toBeCloseTo(25);
      }
    }
  });

  it("runs a closed line's last dash on into its first", () => {
    const ring = track([[0, 0], [250, 0], [250, 250], [0, 250], [0, 0]], true);
    const { runs } = layDashes(ring, dashes);
    const last = runs[runs.length - 1]!;
    expect(last[1]).toBeGreaterThan(1000);
    expect(runs[0]![0]).toBeGreaterThan(0);
    // Round the closing corner, without doubling back.
    const path = runPath(ring, last);
    expect(path).toHaveLength(3);
    expect(path[1]).toMatchObject({ x: 0, y: 0 });
  });
});

describe("runPath", () => {
  it("does not wrap an open line whose last dash ends a hair past it", () => {
    const line = track([[0, 0], [300, 0], [300, 300]]);
    const path = runPath(line, [500, line.length + 1e-9]);
    expect(path).toEqual([{ x: 300, y: 200 }, { x: 300, y: 300 }]);
  });
});

describe("slice", () => {
  it("cuts a curve into pieces that lie on it", () => {
    const points: PathPoint[] = [
      { x: 0, y: 0, curve: true },
      { x: 0, y: 500 },
      { x: 1000, y: 500 },
      { x: 1000, y: 0 },
    ];
    const line = measure(points, [], false);
    const half = slice(line, 0, line.length / 2);
    expect(half).toHaveLength(4);
    expect(half[0]!.curve).toBe(true);
    expect(half[3]!.x).toBeCloseTo(500, 0);
    expect(half[3]!.y).toBeCloseTo(375, 0);
    expect(placeAt(line, line.length / 2).angle).toBeCloseTo(0, 2);
  });
});

describe("laySymbols", () => {
  it("starts anew at each marked point", () => {
    const at = laySymbols(
      track([[0, 0], [300, 0, "corner"], [700, 0]]),
      100, 50, 0, true,
    ); // prettier-ignore
    expect(at).toEqual([50, 150, 250, 350, 450, 550, 650]);
  });

  it("puts them on the ends when there is no end length, once where parts meet", () => {
    const at = laySymbols(
      track([[0, 0], [200, 0, "dash"], [400, 0]]),
      100, 0, 0, false,
    ); // prettier-ignore
    expect(at).toEqual([0, 100, 200, 300, 400]);
  });
});
