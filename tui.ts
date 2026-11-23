// Full-frame TUI rendering (zero dependencies): assembles the header and
// the chart (chart.ts) into one frame, and repaints it flicker-free.
// Pure functions so they can be unit-tested without a terminal.

import { chartWithAxes } from "./chart.ts";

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
 * No newline follows the last line: a frame is exactly `rows` lines, so a
 * trailing newline would land on the bottom row and scroll the header off
 * the top. A trailing newline on the input is tolerated and stripped.
 */
export function paintFrame(
  frame: string,
  prev: PaintState | null,
  cols: number,
  rows: number,
): { out: string; state: PaintState } {
  const body = frame.endsWith("\n") ? frame.slice(0, -1) : frame;
  const lines = body.split("\n");
  const lineCount = lines.length;
  const prevLines = prev?.lines ?? 0;
  let out = "\x1b[?2026h"; // begin synchronized output
  out +=
    prev === null || prev.cols !== cols || prev.rows !== rows
      ? "\x1b[H\x1b[2J"
      : "\x1b[H";
  out += lines.map((l) => `${l}\x1b[K`).join("\n");
  for (let i = lineCount; i < prevLines; i++) out += "\n\x1b[K";
  out += "\x1b[?2026l"; // end synchronized output
  return { out, state: { cols, rows, lines: lineCount } };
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

  // Chart body + axes (chartWithAxes in chart.ts).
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
