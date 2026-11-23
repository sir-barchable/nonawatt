// Chart rendering (zero dependencies): braille area chart, axes, heat
// colors, and sparkline. Pure functions so they can be unit-tested without
// a terminal; frame assembly and repaint live in tui.ts.

const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

export const SPARK_CHARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

// Braille cell dot bits, top row first. Left column: dots 1,2,3,7;
// right column: dots 4,5,6,8. Each cell holds 2 time steps × 4 levels.
const LEFT_BITS = [0x01, 0x02, 0x04, 0x40];
const RIGHT_BITS = [0x08, 0x10, 0x20, 0x80];

/** Green → yellow → red heat color as a truecolor ANSI foreground code. */
export function heatColor(t: number): string {
  const c = Math.min(1, Math.max(0, t));
  const r = c < 0.5 ? Math.round(c * 2 * 255) : 255;
  const g = c < 0.5 ? 255 : Math.round((1 - c) * 2 * 255);
  return `\x1b[38;2;${r};${g};0m`;
}

export interface BrailleOpts {
  /** One sample per sub-column (2 sub-columns per cell); older first. */
  values: (number | undefined)[];
  widthCells: number;
  heightCells: number;
  lo: number;
  hi: number;
  /**
   * Emit per-cell heat colors along the y axis: green at the bottom
   * (low watts) through yellow to red at the top (high watts).
   * Default false.
   */
  color?: boolean;
}

/**
 * Area graph where each terminal cell is a 2×4 braille canvas, so the time
 * axis has sub-character resolution (2 samples per column) and the value
 * axis has 4 levels per row. Returns one string per row, top first.
 */
export function brailleChart(o: BrailleOpts): string[] {
  const { widthCells: W, heightCells: H, lo, hi } = o;
  const span = hi - lo || 1;
  const series: (number | undefined)[] = o.values.slice(-W * 2);
  while (series.length < W * 2) series.unshift(undefined);
  const hOf = (v: number): number =>
    Math.min(H * 4, Math.max(0, Math.round(((v - lo) / span) * H * 4)));

  const rows: string[] = [];
  for (let r = 0; r < H; r++) {
    const base = (H - 1 - r) * 4; // filled dot-rows below this cell
    // Color by vertical position: green at the bottom, red at the top.
    const rowColor = o.color === true ? heatColor((base + 2) / (H * 4)) : "";
    let row = "";
    for (let c = 0; c < W; c++) {
      const a = series[c * 2];
      const b = series[c * 2 + 1];
      const fa = a === undefined ? 0 : Math.min(4, Math.max(0, hOf(a) - base));
      const fb = b === undefined ? 0 : Math.min(4, Math.max(0, hOf(b) - base));
      let bits = 0;
      // k runs top→bottom but fa/fb count filled dot-rows from the
      // bottom, so the threshold mirrors: bottom dots light first.
      for (let k = 0; k < 4; k++) {
        if (fa > 3 - k) bits |= LEFT_BITS[k]!;
        if (fb > 3 - k) bits |= RIGHT_BITS[k]!;
      }
      if (bits === 0) {
        row += " ";
        continue;
      }
      const ch = String.fromCharCode(0x2800 + bits);
      row += rowColor + ch;
    }
    rows.push(row);
  }
  return rows;
}

export interface ChartOpts extends BrailleOpts {
  /** Unit suffix for y-axis labels, e.g. "W" or "°C". Default "". */
  unit?: string;
}

/**
 * Braille chart with axes: y-axis labels + │ gutter on the left, x-axis
 * └─ baseline below. Returns one string per row (chart rows first, then
 * the x-axis line).
 */
export function chartWithAxes(o: ChartOpts): string[] {
  const unit = o.unit ?? "";
  const H = o.heightCells;
  const cells = brailleChart(o);
  const rows: string[] = [];
  // Chart rows, top to bottom: braille cells, heat-colored
  // green (bottom, low watts) → red (top, high watts) along the y axis.
  for (let row = 0; row < H; row++) {
    let label: string;
    if (row === 0) label = `${o.hi.toFixed(1)}${unit}`.padStart(6) + " ";
    else if (row === Math.floor(H / 2))
      label = `${((o.lo + o.hi) / 2).toFixed(1)}${unit}`.padStart(6) + " ";
    else if (row === H - 1)
      label = `${o.lo.toFixed(0)}${unit}`.padStart(6) + " ";
    else label = " ".repeat(7);

    rows.push(`${DIM}${label}│${RESET}${cells[row] ?? ""}${RESET}`);
  }
  // 7-space prefix so └ sits exactly under the │ of the rows above.
  rows.push(`       ${DIM}└${"─".repeat(o.widthCells)}${RESET}`);
  return rows;
}

/** Compact sparkline of the last `width` values. */
export function sparkline(values: number[], width: number): string {
  const vals = values.slice(-Math.max(1, width));
  if (vals.length === 0) return "";
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  return vals
    .map((v) => {
      const f = (v - lo) / span;
      return SPARK_CHARS[Math.min(7, Math.max(0, Math.round(f * 7)))]!;
    })
    .join("");
}
