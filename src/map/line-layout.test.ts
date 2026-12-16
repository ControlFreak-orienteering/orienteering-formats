import { describe, expect, it } from "vitest";
import {
  layDashes,
  layDecreasing,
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

describe("laySymbols with each part's own end symbols", () => {
  const own = (points: Parameters<typeof track>[0]) =>
    laySymbols(track(points), 100, 0, 0, false, 0, undefined, 0.5, true);

  it("puts two symbols on a mark, the second a hair past it", () => {
    const at = own([[0, 0], [200, 0, "corner"], [400, 0]]); // prettier-ignore
    expect(at).toHaveLength(6);
    expect(at.slice(0, 3)).toEqual([0, 100, 200]);
    expect(at[3]).toBeGreaterThan(200);
    expect(at[3]).toBeCloseTo(200, 3);
  });

  it("gives a part too short for two only one, on its first point", () => {
    expect(own([[0, 0], [40, 0]])).toEqual([0]);
  });
});

// Lengths and gap positions measured on maps exported from OCAD (form lines,
// 2 mm dashes and 0.2 mm gaps, in hundredths of a millimetre).
describe("laySymbols with a least number for the whole line", () => {
  const lay = (points: Parameters<typeof track>[0], least = 1) =>
    laySymbols(track(points), 200, 100, 0, true, 0, undefined, 0.5, true, least);

  it("leaves parts too short for two ends without symbols", () => {
    // A fence with a rounded corner: one long part, three tiny ones and a middling one.
    expect(
      lay([[0, 0], [210, 0, "corner"], [260, 0, "corner"], [290, 0, "corner"], [320, 0, "corner"], [470, 0]]),
    ).toEqual([105]); // prettier-ignore
    // A wall with a short return at both ends.
    expect(
      lay([[0, 0], [50, 0, "corner"], [650, 0, "corner"], [700, 0]]),
    ).toEqual([150, 350, 550]); // prettier-ignore
  });

  it("gives a line of only short parts one on its longest", () => {
    expect(lay([[0, 0], [60, 0, "corner"], [200, 0, "corner"], [260, 0]])).toEqual([130]); // prettier-ignore
  });

  it("puts as many as asked for on a short line", () => {
    expect(lay([[0, 0], [60, 0]])).toEqual([30]);
    expect(lay([[0, 0], [60, 0]], 2)).toEqual([15, 45]);
    expect(lay([[0, 0], [300, 0]], 2)).toEqual([75, 225]);
  });
});

describe("laySymbols with a later rounding up", () => {
  it("adds a symbol only when enough of a spacing is left over", () => {
    const count = (length: number) =>
      laySymbols(track([[0, 0], [length, 0]]), 45, 0, 0, true, 0, length, 0.6)
        .length;
    expect(count(45 * 17.5)).toBe(18);
    expect(count(45 * 17.7)).toBe(19);
  });
});

describe("layDashes with OCAD's rule for short lines", () => {
  const ocad: DashPattern = {
    unit: { dashes: [200], gaps: [] },
    gap: 20,
    minGaps: { count: 1, from: 131.5 },
  };
  const gaps = (line: ReturnType<typeof track>, pattern = ocad) =>
    layDashes(line, pattern).gapCentres.map(Math.round);

  it("gives a line shorter than its dash a gap in the middle", () => {
    expect(gaps(track([[0, 0], [199, 0]]))).toEqual([100]);
    expect(gaps(track([[0, 0], [287, 0]]))).toEqual([144]);
  });

  it("leaves a very short line whole, and any line with no gap asked for", () => {
    expect(gaps(track([[0, 0], [116, 0]]))).toEqual([]);
    expect(
      gaps(track([[0, 0], [199, 0]]), {
        ...ocad,
        minGaps: { count: 0, from: 131.5 },
      }),
    ).toEqual([]);
  });

  it("puts the one gap in the longest part between two points", () => {
    const one = gaps(track([[0, 0], [109, 0, "dash"], [201, 0]]));
    expect(one).toHaveLength(1);
    expect(Math.abs(one[0]! - 66)).toBeLessThan(6);
    expect(
      gaps(track([[0, 0], [207, 0, "corner"], [303, 0]])),
    ).toEqual([104]);
  });

  it("puts one in each of two parts nearly as long", () => {
    const [a, b, ...rest] = gaps(
      track([[0, 0], [133, 0, "dash"], [276, 0]]),
    );
    expect(rest).toEqual([]);
    expect(Math.abs(a! - 81)).toBeLessThan(6);
    expect(Math.abs(b! - 185)).toBeLessThan(6);
  });

  it("starts in the middle of a dash at a dash point on the line's end", () => {
    const at = gaps(track([[0, 0, "dash"], [715, 0]]), {
      ...ocad,
      gap: 25,
    });
    [107, 314, 524].forEach((ref, i) =>
      expect(Math.abs(at[i]! - ref)).toBeLessThan(6),
    );
    expect(at).toHaveLength(3);
  });
});

// Measured on a line of 32 mm exported from OCAD: main length 1 mm, end length 0.5 mm,
// last symbol 40 %.
describe("layDecreasing", () => {
  it("lays 45 symbols, closer and smaller towards the end", () => {
    const at = layDecreasing(0, 3200, 100, 50, false, 0.4);
    expect(at).toHaveLength(45);
    expect(at[0]!.at).toBeCloseTo(50, 6);
    expect(at[44]!.at).toBeCloseTo(3150, 6);
    expect(at[0]!.scale).toBe(1);
    expect(at[44]!.scale).toBeCloseTo(0.4, 6);
    expect(at[1]!.at - at[0]!.at).toBeGreaterThan(95);
    expect(at[44]!.at - at[43]!.at).toBeLessThan(45);
  });

  it("lays as many with the largest in the middle when both ends are small", () => {
    const at = layDecreasing(0, 3200, 100, 50, true, 0.4);
    expect(at).toHaveLength(45);
    expect(at[0]!.scale).toBeCloseTo(0.4, 6);
    expect(at[22]!.scale).toBe(1);
    expect(at[44]!.scale).toBeCloseTo(0.4, 6);
    expect(at[44]!.at).toBeCloseTo(3150, 6);
  });

  it("has nothing to lay without room or spacing", () => {
    expect(layDecreasing(0, 80, 100, 50, false, 0.4)).toEqual([]);
    expect(layDecreasing(0, 3200, 0, 50, false, 0.4)).toEqual([]);
  });
});

// Measured on lines exported from OCAD: dashes of 2 mm, gaps of 0.25 mm, no end length.
describe("layDashes with ends without a dash", () => {
  const pattern = (count: number) => ({
    unit: { dashes: [200], gaps: [] },
    gap: 25,
    end: { dashes: [0], gaps: [] },
    minGaps: { count, from: 131.5 },
  });
  const runs = (length: number, count = 1) =>
    layDashes(track([[0, 0], [length, 0]]), pattern(count)).runs; // prettier-ignore

  it("starts and ends the line with a gap", () => {
    const long = runs(3200);
    expect(long).toHaveLength(14);
    expect(long[0]![0]).toBeCloseTo(25, 6);
    expect(long[13]![1]).toBeCloseTo(3175, 6);
    expect(runs(300)).toEqual([[25, 275]]);
    expect(runs(450)).toHaveLength(2);
  });

  it("gives the shortest lines only the gaps the symbol asks for", () => {
    expect(runs(60, 0)).toEqual([[0, 60]]);
    expect(runs(60, 1)).toEqual([[25, 60]]);
    expect(runs(60, 2)).toEqual([[25, 35]]);
    expect(runs(200, 0)).toEqual([[25, 175]]);
  });
});

describe("layDashes with a gap inside the dash", () => {
  const pattern = {
    unit: { dashes: [100, 100], gaps: [25] },
    gap: 80,
    end: { dashes: [225], gaps: [] },
    minGaps: { count: 1, from: 131.5 },
  };
  const runs = (length: number) =>
    layDashes(track([[0, 0], [length, 0]]), pattern).runs; // prettier-ignore

  it("keeps two ends and the gap between them on a short line", () => {
    expect(runs(200)).toEqual([[0, 60], [140, 200]]); // prettier-ignore
  });

  it("draws nothing of a line shorter than the gap", () => {
    expect(runs(60)).toEqual([]);
  });
});
