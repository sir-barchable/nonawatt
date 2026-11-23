#!/usr/bin/env bun
// nonawatt — live RPi5 power-draw TUI.
// Reads `vcgencmd pmic_read_adc`, sums I*V over the 12 PMIC rails and applies
// the USB-meter calibration from https://github.com/jfikar/RPi5-power
// (real_W = pmic_W * 1.1451 + 0.5879). Falls back to clearly-labelled demo
// data when the PMIC is unreachable (e.g. inside a container without
// /dev/vcio_gencmd).

import { avgLast, demoWatts, sampleLive, type PowerSample } from "./power.ts";
import { demoTempC, readSensors } from "./sensors.ts";
import { paintFrame, renderFrame, type PaintState } from "./tui.ts";

interface Flags {
  intervalMs: number;
  window: number;
  demo: boolean;
  once: boolean;
  temp: boolean;
  avgWindow: number;
  json: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): Flags {
  // Retain far more samples than any window fits (an hour at 1 Hz): a wide
  // terminal — or widening it later — always has data to fill the chart.
  const DEFAULT_KEEP = 3600;
  const f: Flags = {
    intervalMs: 1000,
    window: DEFAULT_KEEP,
    demo: false,
    once: false,
    temp: false,
    avgWindow: 10,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    if (a === "--demo") f.demo = true;
    else if (a === "--once") f.once = true;
    else if (a === "--temp") f.temp = true;
    else if (a === "--avg-window")
      f.avgWindow = Math.max(1, Math.floor(Number(argv[++i] ?? "") || 10));
    else if (a.startsWith("--avg-window="))
      f.avgWindow = Math.max(
        1,
        Math.floor(Number(a.split("=")[1] ?? "") || 10),
      );
    else if (a === "--json") f.json = true;
    else if (a === "--help" || a === "-h") f.help = true;
    else if (a === "--interval" || a === "-i")
      f.intervalMs = Math.max(200, Number(argv[++i] ?? "") || 1000);
    else if (a === "--window" || a === "-w")
      f.window = Math.max(
        10,
        Math.floor(Number(argv[++i] ?? "") || DEFAULT_KEEP),
      );
    else if (a.startsWith("--interval="))
      f.intervalMs = Math.max(200, Number(a.split("=")[1] ?? "") || 1000);
    else if (a.startsWith("--window="))
      f.window = Math.max(
        10,
        Math.floor(Number(a.split("=")[1] ?? "") || DEFAULT_KEEP),
      );
  }
  return f;
}

const HELP = `nonawatt — RPi5 power-draw TUI

Usage: bun run index.ts [flags]

  --demo            use simulated data (also the fallback when vcgencmd fails)
  --once            print one reading and exit (for scripts; needs live PMIC
                    unless --demo is given)
  --json            with --once, print JSON instead of text
  --temp            graph temperature (°C) instead of power
  -i, --interval N  sample period in ms (default 1000, min 200)
  -w, --window N    samples of history to keep (default 3600)
  --avg-window N    samples averaged into the headline value (default 10)
  -h, --help        this text
  Tab               toggle power/temperature graph

Live readings come from \`vcgencmd pmic_read_adc\` and need device access
(/dev/vcio_gencmd, usually the video group on Pi OS). Inside containers that
device is typically absent, so the TUI shows DEMO data and says so.
`;

function takeSample(
  forceDemo: boolean,
  t0: number,
): PowerSample | { error: string } {
  if (forceDemo) {
    return {
      watts: demoWatts((Date.now() - t0) / 1000),
      rawWatts: NaN,
      live: false,
    };
  }
  const s = sampleLive();
  if ("error" in s) return s;
  return s;
}

function main(): void {
  const flags = parseArgs(Bun.argv.slice(2));
  if (flags.help) {
    console.log(HELP);
    process.exit(0);
  }

  // --- single-shot mode -------------------------------------------------
  if (flags.once) {
    if (flags.temp) {
      const sensors = readSensors();
      const t = sensors.tempC ?? (flags.demo ? demoTempC(0) : null);
      if (t === null) {
        console.error("nonawatt: no live temperature data (no hwmon sensors)");
        console.error(
          "hint: run on a Pi 5, or retry with --demo for simulated data",
        );
        process.exit(2);
      }
      const p = takeSample(flags.demo, Date.now());
      const watts = "error" in p ? null : p.watts;
      const live = sensors.tempC !== null && !("error" in p) && p.live;
      if (flags.json) {
        console.log(
          JSON.stringify({
            celsius: Number(t.toFixed(1)),
            watts: watts === null ? null : Number(watts.toFixed(3)),
            live,
          }),
        );
      } else {
        const tag = live ? "LIVE" : "DEMO";
        const w = watts === null ? "watts n/a" : `${watts.toFixed(2)} W`;
        console.log(`${tag} ${t.toFixed(1)} °C (${w})`);
      }
      process.exit(0);
    }
    const s = takeSample(flags.demo, Date.now());
    if ("error" in s) {
      console.error(`nonawatt: no live PMIC data (${s.error})`);
      console.error(
        "hint: run on Pi OS with /dev/vcio_gencmd access, or retry with --demo",
      );
      process.exit(2);
    }
    if (flags.json) {
      console.log(
        JSON.stringify({
          watts: Number(s.watts.toFixed(3)),
          rawWatts: Number.isNaN(s.rawWatts)
            ? null
            : Number(s.rawWatts.toFixed(3)),
          live: s.live,
        }),
      );
    } else {
      const tag = s.live ? "LIVE" : "DEMO";
      const raw = Number.isNaN(s.rawWatts)
        ? "raw n/a"
        : `raw ${s.rawWatts.toFixed(2)} W`;
      console.log(`${tag} ${s.watts.toFixed(2)} W (${raw})`);
    }
    process.exit(0);
  }

  // --- interactive TUI ---------------------------------------------------
  const history: number[] = [];
  const tempHistory: number[] = [];
  let rawWatts: number | null = null;
  let fanRpm: number | null = null;
  let live = !flags.demo;
  let showTemp = flags.temp;
  let liveNote: string | undefined;
  const t0 = Date.now();
  const useTty = process.stdout.isTTY === true;

  const poll = (): void => {
    // Board sensors are independent of the power source: real readings
    // even when power itself falls back to demo data.
    const sensors = readSensors();
    fanRpm = sensors.fanRpm;
    const t =
      sensors.tempC ??
      (flags.demo ? demoTempC((Date.now() - t0) / 1000) : null);
    if (t !== null) {
      tempHistory.push(t);
      while (tempHistory.length > flags.window) tempHistory.shift();
    }
    const s = takeSample(flags.demo, t0);
    if ("error" in s) {
      // Graceful fallback: keep the app useful, but never present
      // simulated data as real measurements.
      live = false;
      liveNote = `no PMIC data (${s.error}) — showing DEMO data; run on Pi OS with vcgencmd access for live readings`;
      history.push(demoWatts((Date.now() - t0) / 1000));
      rawWatts = null;
    } else {
      live = s.live;
      liveNote = s.live ? undefined : "demo mode (--demo)";
      history.push(s.watts);
      rawWatts = s.rawWatts;
    }
    while (history.length > flags.window) history.shift();
  };

  let paint: PaintState | null = null;
  const draw = (): void => {
    if (!useTty) {
      const series = showTemp ? tempHistory : history;
      const cur = avgLast(series, flags.avgWindow) ?? 0;
      process.stdout.write(
        `${live ? "LIVE" : "DEMO"} ${cur.toFixed(showTemp ? 1 : 2)} ${showTemp ? "°C" : "W"}\n`,
      );
      return;
    }
    const cols = process.stdout.columns || 80;
    const rows = process.stdout.rows || 24;
    const frame = renderFrame({
      history: showTemp ? tempHistory : history,
      metric: showTemp ? "temp" : "power",
      powerW: avgLast(history, flags.avgWindow),
      rawWatts,
      live,
      liveNote,
      width: cols,
      height: rows,
      intervalMs: flags.intervalMs,
      tempC: avgLast(tempHistory, flags.avgWindow),
      fanRpm,
    });
    // Repaint in place without a full-screen clear (no flash); a clear
    // happens only on the first paint and on terminal resize.
    const painted = paintFrame(frame, paint, cols, rows);
    paint = painted.state;
    process.stdout.write(painted.out);
  };

  let cleanedUp = false;
  const cleanup = (): void => {
    // Runs once: stop() calls it, then "exit" fires it again — re-emitting
    // the leave-alt-screen sequence would disturb the restored screen.
    if (cleanedUp) return;
    cleanedUp = true;
    if (useTty) {
      // Leave alternate screen, restore cursor and attributes.
      process.stdout.write("\x1b[?1049l\x1b[?25h\x1b[0m");
    } else {
      try {
        process.stdout.write("");
      } catch {
        /* noop */
      }
    }
    try {
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    } catch {
      /* noop */
    }
  };

  if (!useTty) {
    // Piped output: emit a line per sample, no escape codes.
    poll();
    draw();
    const timer = setInterval(() => {
      poll();
      draw();
    }, flags.intervalMs);
    const stop = (): void => {
      clearInterval(timer);
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return;
  }

  // Full-screen TTY mode: alternate screen + hidden cursor.
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  // Stays undefined until the first tick so stop() always exits cleanly,
  // even if a signal arrives before the interval is created.
  // eslint-disable-next-line prefer-const
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (timer !== undefined) clearInterval(timer);
    cleanup();
    process.exit(0);
  };

  try {
    process.stdin.setRawMode(true);
  } catch {
    /* keypress quit may be unavailable; Ctrl-C still works */
  }
  process.stdin.resume();
  process.stdin.on("data", (d: Buffer) => {
    const s = d.toString();
    if (s === "q" || s === "Q" || s === "\x1b" || s === "\x03") stop();
    else if (s === "\t") {
      showTemp = !showTemp;
      poll();
      draw();
    }
  });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("exit", cleanup);

  poll();
  draw();
  timer = setInterval(() => {
    poll();
    draw();
  }, flags.intervalMs);
}

main();
