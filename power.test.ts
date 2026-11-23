import { describe, expect, test } from "bun:test";
import {
  CAL_OFFSET,
  CAL_SLOPE,
  avgLast,
  calibrated,
  demoWatts,
  parsePmicOutput,
} from "./power.ts";
import { brailleChart, chartWithAxes, heatColor, sparkline } from "./chart.ts";
import { paintFrame, renderFrame } from "./tui.ts";

// Matching ESC is the point: strips ANSI SGR/erase sequences so tests assert
// on visible width rather than escape bytes.
// eslint-disable-next-line no-control-regex
const stripAnsi = (x: string): string => x.replace(/\x1b\[[0-9;]*m/g, "");

// Exact sample output quoted in https://github.com/jfikar/RPi5-power README.
const FIXTURE = ` 3V7_WL_SW_A current(0)=0.00000000A
   3V3_SYS_A current(1)=0.06245952A
   1V8_SYS_A current(2)=0.16102850A
  DDR_VDD2_A current(3)=0.00780744A
  DDR_VDDQ_A current(4)=0.00000000A
   1V1_SYS_A current(5)=0.17566740A
    0V8_SW_A current(6)=0.32791250A
  VDD_CORE_A current(7)=10.87674000A
   3V3_DAC_A current(17)=0.00036630A
   3V3_ADC_A current(18)=0.00042735A
   0V8_AON_A current(16)=0.00579975A
      HDMI_A current(22)=0.01367520A
 3V7_WL_SW_V volt(8)=3.79999600V
   3V3_SYS_V volt(9)=3.30632200V
   1V8_SYS_V volt(10)=1.79828900V
  DDR_VDD2_V volt(11)=1.10292900V
  DDR_VDDQ_V volt(12)=0.60476130V
   1V1_SYS_V volt(13)=1.10439400V
    0V8_SW_V volt(14)=0.80256330V
  VDD_CORE_V volt(15)=0.89745940V
   3V3_DAC_V volt(20)=3.30494200V
   3V3_ADC_V volt(21)=3.30219400V
   0V8_AON_V volt(19)=0.79736190V
      HDMI_V volt(23)=5.07056000V
     EXT5V_V volt(24)=5.06788000V
      BATT_V volt(25)=3.01110800V`;

describe("parsePmicOutput", () => {
  test("sums the 12 rails with both readings and ignores volt-only lines", () => {
    const r = parsePmicOutput(FIXTURE);
    expect(r.rails).toBe(12);
    expect(r.rawWatts).toBeCloseTo(10.799894, 5);
    expect(r.perRail["EXT5V"]).toBeUndefined();
    expect(r.perRail["BATT"]).toBeUndefined();
    expect(r.perRail["VDD_CORE"]).toBeCloseTo(10.87674 * 0.8974594, 6);
  });

  test("applies the USB-meter calibration", () => {
    const r = parsePmicOutput(FIXTURE);
    expect(calibrated(r.rawWatts)).toBeCloseTo(
      r.rawWatts * CAL_SLOPE + CAL_OFFSET,
      9,
    );
    expect(calibrated(r.rawWatts)).toBeCloseTo(12.954859, 4);
  });

  test("rejects empty output", () => {
    expect(() => parsePmicOutput("")).toThrow();
    expect(() => parsePmicOutput("garbage\nlines\n")).toThrow();
  });
});

describe("demoWatts", () => {
  test("stays in a plausible board-draw band and is deterministic", () => {
    expect(demoWatts(3.0)).toBe(demoWatts(3.0));
    for (let t = 0; t < 120; t += 0.5) {
      const w = demoWatts(t);
      expect(w).toBeGreaterThan(3);
      expect(w).toBeLessThan(7);
    }
  });
});

describe("tui", () => {
  test("sparkline uses one char per value", () => {
    expect(sparkline([1, 2, 3, 4], 4)).toHaveLength(4);
    expect(sparkline([], 10)).toBe("");
  });

  test("headline carries the readings with no mode text", () => {
    const f = renderFrame({
      history: [5.0, 5.5, 6.0],
      rawWatts: 4.8,
      live: true,
      width: 80,
      height: 24,
      intervalMs: 1000,
    });
    const head = f.split("\n")[0]!;
    expect(head).toContain("nonawatt");
    expect(head).toContain("●");
    expect(head).toContain("6.00 W");
    expect(f).not.toContain("LIVE");
    expect(f).not.toContain("RPi5 power draw");
    expect(f).toContain("\u2514"); // x axis present (corner-alignment covered exactly below)
  });

  test("frame flags demo data", () => {
    const f = renderFrame({
      history: [5.0],
      rawWatts: null,
      live: false,
      liveNote: "no PMIC data — showing DEMO data",
      width: 80,
      height: 24,
      intervalMs: 1000,
    });
    expect(f).toContain("DEMO");
    expect(f).toContain("no PMIC data");
  });
});

describe("braille graph", () => {
  test("heat color runs green → yellow → red", () => {
    expect(heatColor(0)).toBe("\x1b[38;2;0;255;0m");
    expect(heatColor(0.5)).toBe("\x1b[38;2;255;255;0m");
    expect(heatColor(1)).toBe("\x1b[38;2;255;0;0m");
    expect(heatColor(-1)).toBe(heatColor(0));
    expect(heatColor(2)).toBe(heatColor(1));
  });

  test("two samples share one cell (sub-character widths)", () => {
    // [min, max] in a single 1×1 cell: left dot-column empty,
    // right dot-column full → U+28B8.
    expect(
      brailleChart({
        values: [0, 1],
        widthCells: 1,
        heightCells: 1,
        lo: 0,
        hi: 1,
      }),
    ).toEqual(["⢸"]);
    // Both at max → full cell → U+28FF.
    expect(
      brailleChart({
        values: [1, 1],
        widthCells: 1,
        heightCells: 1,
        lo: 0,
        hi: 1,
      }),
    ).toEqual(["⣿"]);
    // Half height fills the BOTTOM dots of the cell, not the top ones —
    // a flipped threshold detaches spike tips into floating dots.
    expect(
      brailleChart({
        values: [0, 0.5],
        widthCells: 1,
        heightCells: 1,
        lo: 0,
        hi: 1,
      }),
    ).toEqual([
      "⢠", // dots 6+8 (right column, bottom two)
    ]);
    expect(
      brailleChart({
        values: [0.5, 0],
        widthCells: 1,
        heightCells: 1,
        lo: 0,
        hi: 1,
      }),
    ).toEqual([
      "⡄", // dots 3+7 (left column, bottom two)
    ]);
    // Both at min → blank cell.
    expect(
      brailleChart({
        values: [0, 0],
        widthCells: 1,
        heightCells: 1,
        lo: 0,
        hi: 1,
      }),
    ).toEqual([" "]);
  });

  test("heat runs along the y axis: green bottom, red top", () => {
    const rows = brailleChart({
      values: [10, 10, 10, 10],
      widthCells: 2,
      heightCells: 3,
      lo: 0,
      hi: 10,
      color: true,
    });
    // Row midpoints sit at 10/12, 6/12 and 2/12 of the axis height.
    expect(rows[0]!.startsWith(heatColor(10 / 12))).toBe(true); // red
    expect(rows[1]!.startsWith(heatColor(0.5))).toBe(true); // yellow
    expect(rows[2]!.startsWith(heatColor(2 / 12))).toBe(true); // green
    // Same value in every column: color must not depend on the data.
    expect(rows[0]).toContain("\x1b[38;2;255;");
    expect(rows[2]).not.toContain("\x1b[38;2;255;");
  });

  test("empty cells stay uncolored", () => {
    const rows = brailleChart({
      values: [0, 0],
      widthCells: 1,
      heightCells: 2,
      lo: 0,
      hi: 10,
      color: true,
    });
    expect(rows).toEqual([" ", " "]);
  });

  test("frame bars are red at the top of the axis, green at the base", () => {
    const f = renderFrame({
      history: [1, 1, 5, 5, 9, 9],
      rawWatts: 4.0,
      live: true,
      width: 60,
      height: 20,
      intervalMs: 1000,
    });
    const chartLines = f.split("\n").filter((l) => l.includes("│"));
    const colored = chartLines.filter((l) => l.includes("\x1b[38;2;"));
    expect(colored.length).toBeGreaterThan(0);
    expect(colored[0]).toContain("\x1b[38;2;255;"); // bar tops → red
    const base = colored[colored.length - 1]!;
    expect(base).toContain(";255;0m"); // bar base → green
    expect(base).not.toContain("\x1b[38;2;255;");
  });

  describe("paintFrame", () => {
    const frame3 = "a\nb\nc\n";
    const frame5 = "a\nb\nc\nd\ne\n";

    test("first paint clears once and uses synchronized output", () => {
      const { out, state } = paintFrame(frame3, null, 80, 24);
      expect(out.startsWith("\x1b[?2026h\x1b[H\x1b[2J")).toBe(true);
      expect(out.endsWith("\x1b[?2026l")).toBe(true);
      expect(state).toEqual({ cols: 80, rows: 24, lines: 3 });
    });

    test("steady-state repaint has no full clear", () => {
      const first = paintFrame(frame3, null, 80, 24);
      const { out, state } = paintFrame(frame3, first.state, 80, 24);
      expect(out).not.toContain("\x1b[2J");
      expect(out.startsWith("\x1b[?2026h\x1b[H")).toBe(true);
      expect(state.lines).toBe(3);
      // Every line erases its tail so shrunken content leaves no ghosts.
      expect(out).toContain("a\x1b[K\n");
    });

    test("resize triggers a full clear", () => {
      const first = paintFrame(frame3, null, 80, 24);
      const { out } = paintFrame(frame3, first.state, 100, 24);
      expect(out).toContain("\x1b[2J");
    });

    test("full-height frame does not scroll the header off the top", () => {
      // A frame is exactly `height` lines; a newline after the last line
      // lands on the bottom row and scrolls the header (line 1) away.
      const frame = renderFrame({
        history: [5.0, 6.0],
        rawWatts: 4.8,
        live: true,
        width: 80,
        height: 24,
        intervalMs: 1000,
      });
      expect(frame.endsWith("\n")).toBe(false);
      const { out, state } = paintFrame(frame, null, 80, 24);
      expect(state.lines).toBe(24);
      expect(out.endsWith("\x1b[K\x1b[?2026l")).toBe(true);
    });

    test("shrunk frames blank their leftover rows", () => {
      const first = paintFrame(frame5, null, 80, 24);
      const { out, state } = paintFrame(frame3, first.state, 80, 24);
      expect(out).toContain("\x1b[K\n\x1b[K\x1b[?2026l");
      expect(state.lines).toBe(3);
    });
  });

  describe("frame geometry", () => {
    test("chart claims the note row when there is no note", () => {
      const base = {
        history: [1, 1, 5, 5, 9, 9],
        rawWatts: 4.0,
        width: 60,
        height: 20,
        intervalMs: 1000,
      };
      const rows = (f: string): number =>
        f.split("\n").filter((l) => l.includes("\u2502")).length;
      const withNote = renderFrame({ ...base, live: false, liveNote: "demo" });
      const without = renderFrame({ ...base, live: true });
      expect(rows(without)).toBe(rows(withNote) + 1);
    });

    test("x and y axes meet at one corner", () => {
      const f = stripAnsi(
        renderFrame({
          history: [1, 1, 5, 5, 9, 9],
          rawWatts: 4.0,
          live: true,
          width: 60,
          height: 20,
          intervalMs: 1000,
        }),
      );
      const lines = f.split("\n");
      const chartRows = lines.filter((l) => l.includes("│"));
      const axis = lines.find((l) => l.includes("└"))!;
      const barCols = new Set(chartRows.map((l) => l.indexOf("│")));
      expect(barCols.size).toBe(1); // y axis is straight
      const corner = [...barCols][0]!;
      expect(axis.indexOf("└")).toBe(corner); // x axis starts under it
      // The ─ run spans exactly the chart body width.
      const bodyWidth = chartRows[0]!.length - corner - 1;
      expect(axis.slice(corner + 1, corner + 1 + bodyWidth)).toBe(
        "─".repeat(bodyWidth),
      );
    });

    test("y axis scales to the whole drawn window, clipping nothing", () => {
      // Spike older than the last W samples but still on screen (the chart
      // shows ~2W samples): the axis must reach it instead of flattening it.
      const history = [10, ...Array(141).fill(4)];
      const f = renderFrame({
        history,
        rawWatts: null,
        live: true,
        width: 80,
        height: 24,
        intervalMs: 1000,
      });
      expect(f).toContain(`${(10 * 1.15).toFixed(1)}W`);
    });

    test("frame chart uses braille cells with heat colors", () => {
      const f = renderFrame({
        history: [4.0, 4.5, 5.0, 5.5, 6.0, 5.5, 5.0, 4.5],
        rawWatts: 4.8,
        live: true,
        width: 60,
        height: 20,
        intervalMs: 1000,
      });
      expect(f).toMatch(/[\u2801-\u28ff]/);
      expect(f).toContain("\x1b[38;2;");
    });
  }); // frame geometry
}); // braille graph

describe("temp metric", () => {
  const base = {
    rawWatts: 3.9,
    live: true,
    width: 80,
    height: 24,
    intervalMs: 1000,
    tempC: 46.9,
    fanRpm: 3000,
    powerW: 4.26,
  };

  test("headlines °C with watts secondary and no duplicate temp", () => {
    const f = renderFrame({ ...base, history: [44, 45, 46.9], metric: "temp" });
    expect(f).toContain("46.9°C");
    expect(f).toContain("4.26 W");
    expect(f).toContain("3000 rpm");
    expect(f.split("46.9").length - 1).toBe(1);
  });

  test("temp axis pads around the data instead of zero-basing", () => {
    const f = renderFrame({ ...base, history: [45, 50, 55], metric: "temp" });
    expect(f).toContain(`${(55 + (55 - 45) * 0.25).toFixed(1)}°C`);
    expect(f).toContain("50.0°C"); // true mid of the 42.5–57.5 axis
  });

  test("power mode is unchanged and zero-based", () => {
    const f = renderFrame({ ...base, history: [45, 50, 55] });
    expect(f).toContain(`${(55 * 1.15).toFixed(1)}W`);
    expect(f).toContain("31.6W"); // zero-based mid
  });
});

describe("chartWithAxes", () => {
  test("labels the y axis and aligns the x-axis corner", () => {
    const rows = chartWithAxes({
      values: [1, 1, 9, 9],
      widthCells: 4,
      heightCells: 4,
      lo: 0,
      hi: 10,
      unit: "W",
    });
    expect(rows).toHaveLength(5);
    const plain = rows.map(stripAnsi);
    expect(plain[0]).toContain("10.0W");
    expect(plain[2]).toContain("5.0W");
    expect(plain[3]).toContain("0W");
    const bars = plain.slice(0, 4).map((l) => l.indexOf("\u2502"));
    expect(new Set(bars).size).toBe(1);
    const corner = bars[0]!;
    expect(plain[4]!.indexOf("\u2514")).toBe(corner);
    expect(plain[4]).toContain("\u2514" + "\u2500".repeat(4));
  });
});

describe("header metric highlight", () => {
  const base = {
    history: [4.0, 4.26],
    rawWatts: 3.9,
    live: true,
    width: 80,
    height: 22,
    intervalMs: 1000,
    tempC: 46.9,
    fanRpm: 3000,
    powerW: 4.26,
  };
  const head = (f: string): string => f.split("\n")[0]!;

  test("slots stay put while the highlight follows the active metric", () => {
    const power = head(renderFrame(base));
    const temp = head(renderFrame({ ...base, metric: "temp" }));
    for (const h of [power, temp]) {
      expect(h.indexOf("4.26 W")).toBeLessThan(h.indexOf("46.9°C"));
    }
    expect(power).toContain("\x1b[1m\x1b[36m4.26 W");
    expect(temp).toContain("\x1b[1m\x1b[36m46.9°C");
    expect(temp).not.toContain("\x1b[1m\x1b[36m4.26 W");
  });
});

describe("avgLast", () => {
  test("averages the trailing window", () => {
    expect(avgLast([1, 2, 3, 4], 2)).toBe(3.5);
    expect(avgLast([1, 2, 3, 4], 10)).toBe(2.5);
    expect(avgLast([5], 5)).toBe(5);
    expect(avgLast([], 5)).toBeNull();
  });
});
