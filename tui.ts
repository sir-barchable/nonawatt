// Minimal ANSI TUI rendering (zero dependencies).
// Pure functions so they can be unit-tested without a terminal.

export const SPARK_CHARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
};

export function colorFor(mode: "live" | "demo"): string {
  return mode === "live" ? ANSI.green : ANSI.yellow;
}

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
 * Braille chart with axes, sitting next to brailleChart: y-axis labels +
 * │ gutter on the left, x-axis └─ baseline below. Returns one string per
 * row (chart rows first, then the x-axis line).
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

    rows.push(
      `${ANSI.dim}${label}│${ANSI.reset}${cells[row] ?? ""}${ANSI.reset}`,
    );
  }
  // 7-space prefix so └ sits exactly under the │ of the rows above.
  rows.push(`       ${ANSI.dim}└${"─".repeat(o.widthCells)}${ANSI.reset}`);
  return rows;
}

export interface PaintState {
  cols: number;
  rows: number;
  /** Content lines in the previously painted frame. */
  lines: number;
}

/**
 * Wrap a frame for flicker-free repaint: home the cursor and overwrite in
 * place instead of clearing the screen (the classic flash source). Every
 * line is suffixed with erase-to-end-of-line so shrunken lines leave no
 * stale tail characters; leftover rows from a shrunk frame are blanked;
 * a full clear happens only on terminal resize. Synchronized-output markers
 * (ignored by terminals without support) prevent torn frames mid-write.
 * `frame` must end with a newline, as `renderFrame` produces.
 */
export function paintFrame(
  frame: string,
  prev: PaintState | null,
  cols: number,
  rows: number,
): { out: string; state: PaintState } {
  const lineCount = frame.endsWith("\n")
    ? frame.split("\n").length - 1
    : frame.split("\n").length;
  const prevLines = prev?.lines ?? 0;
  let out = "\x1b[?2026h"; // begin synchronized output
  out +=
    prev === null || prev.cols !== cols || prev.rows !== rows
      ? "\x1b[H\x1b[2J"
      : "\x1b[H";
  out += frame.replaceAll("\n", "\x1b[K\n");
  for (let i = lineCount; i < prevLines; i++) {
    out += "\x1b[K";
    if (i + 1 < prevLines) out += "\n";
  }
  out += "\x1b[?2026l"; // end synchronized output
  return { out, state: { cols, rows, lines: lineCount } };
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

export interface FrameOpts {
  history: number[];
  rawWatts: number | null;
  live: boolean;
  liveNote?: string;
  width: number;
  height: number;
  intervalMs: number;
  /** Board sensors; omitted from the line when null. */
  tempC?: number | null;
  fanRpm?: number | null;
  /** Graph metric. "temp" plots °C with data-range scaling; default "power". */
  metric?: "power" | "temp";
  /** Current watts, shown as secondary info in temp mode. */
  powerW?: number | null;
}

function stats(vals: number[]): { avg: number; min: number; max: number } {
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return { avg, min: Math.min(...vals), max: Math.max(...vals) };
}

/** Render one full terminal frame (alternate-screen friendly). */
export function renderFrame(o: FrameOpts): string {
  const W = Math.max(20, o.width);
  const H = Math.max(6, o.height);
  const labelW = 8; // " 12.3W |" prefix per chart row
  const chartW = Math.max(10, W - labelW - 1);
  // Claim the note's row for the chart when there is no note to show.
  const hasNote = !o.live && o.liveNote;
  const chartH = Math.max(4, H - 3 + (hasNote ? 0 : 1));

  // The axis must scale to the same window the chart draws (chartW*2
  // samples). Scaling to a shorter slice clips older on-screen spikes flat.
  const windowed = o.history.slice(-chartW * 2);
  const cur = windowed.length > 0 ? windowed[windowed.length - 1]! : 0;
  const { min, max } =
    windowed.length > 0 ? stats(windowed) : { min: 0, max: 0 };

  const modeColor = colorFor(o.live ? "live" : "demo");
  // Power is zero-based so it stays honest; a temperature band sits far above
  // zero, so temp mode pads around the data range instead (else it reads flat).
  const isTemp = o.metric === "temp";
  const unit = isTemp ? "°C" : "W";
  const dataSpan = max - min || 1;
  const lo = !isTemp || windowed.length === 0 ? 0 : min - dataSpan * 0.25;
  const hi = Math.max(1, isTemp ? max + dataSpan * 0.25 : max * 1.15);

  // Header slots stay in fixed positions (watts, temp, fan); the active
  // metric is highlighted instead of being moved to the front.
  const on = (st: string): string =>
    `${ANSI.bold}${ANSI.cyan}${st}${ANSI.reset}`;
  const off = (st: string): string => `${ANSI.dim}${st}${ANSI.reset}`;
  const watts = o.powerW ?? (!isTemp ? cur : null);
  const temp = o.tempC ?? (isTemp && windowed.length > 0 ? cur : null);
  const slots: string[] = [];
  if (watts !== null)
    slots.push(
      isTemp ? off(`${watts.toFixed(2)} W`) : on(`${watts.toFixed(2)} W`),
    );
  if (temp !== null)
    slots.push(
      isTemp ? on(`${temp.toFixed(1)}°C`) : off(`${temp.toFixed(1)}°C`),
    );
  if (o.fanRpm != null) slots.push(off(`${Math.round(o.fanRpm)} rpm`));
  const head =
    `${ANSI.bold}nonawatt${ANSI.reset} ${modeColor}${ANSI.bold}●${ANSI.reset}  ` +
    slots.join(`${ANSI.dim} · ${ANSI.reset}`);
  const L: string[] = [];
  L.push(head);
  if (!o.live && o.liveNote) {
    L.push(`${ANSI.yellow}! ${o.liveNote}${ANSI.reset}`);
  }

  // Chart body + axes (see chartWithAxes next to brailleChart).
  L.push(
    ...chartWithAxes({
      values: windowed,
      widthCells: chartW,
      heightCells: chartH,
      lo,
      hi,
      color: true,
      unit,
    }),
  );
  return L.join("\n");
}
