// Power sampling for Raspberry Pi 5.
//
// Methodology (from https://github.com/jfikar/RPi5-power):
//   - `vcgencmd pmic_read_adc` reports per-rail currents (suffixed `_A`) and
//     voltages (suffixed `_V`) from the Pi 5 PMIC.
//   - The board's total draw is estimated by summing I*V over the rails that
//     have BOTH a current and a voltage reading (12 branches). Volt-only
//     lines (EXT5V_V, BATT_V) carry no current reading and are ignored.
//   - That PMIC sum under-reads the wall/USB-C draw (unmeasured 5V rail:
//     USB devices, HATs, NVMe), so a linear USB-meter calibration is applied:
//         real_W = pmic_W * 1.1451 + 0.5879

export const CAL_SLOPE = 1.1451;
export const CAL_OFFSET = 0.5879;

/** Calibrated board estimate from a raw PMIC sum. */
export function calibrated(pmicWatts: number): number {
  return pmicWatts * CAL_SLOPE + CAL_OFFSET;
}

export interface PmicBreakdown {
  /** Raw summed I*V over rails with both readings. */
  rawWatts: number;
  /** Number of rails paired (expected 12 on a Pi 5). */
  rails: number;
  /** Per-rail watts, keyed by rail base name (e.g. "VDD_CORE"). */
  perRail: Record<string, number>;
}

const LINE_RE =
  /^\s*(\S+?)\s+(current|volt)\(\d+\)\s*=\s*([0-9]*\.?[0-9]+)\s*[AV]\s*$/;

function baseName(name: string): string {
  return name.endsWith("_A") || name.endsWith("_V") ? name.slice(0, -2) : name;
}

/**
 * Parse `vcgencmd pmic_read_adc` output. Pairs currents with voltages by rail
 * name and sums I*V over rails present in both maps. Throws on empty/garbled
 * input so callers can distinguish "no data" from "zero watts".
 */
export function parsePmicOutput(text: string): PmicBreakdown {
  const currents = new Map<string, number>();
  const voltages = new Map<string, number>();

  for (const line of text.split("\n")) {
    const m = LINE_RE.exec(line.trim());
    if (!m) continue;
    const name = m[1];
    const kind = m[2];
    const value = m[3];
    if (name === undefined || kind === undefined || value === undefined)
      continue;
    const v = Number(value);
    if (!Number.isFinite(v)) continue;
    if (kind === "current") currents.set(baseName(name), v);
    else voltages.set(baseName(name), v);
  }

  if (currents.size === 0 && voltages.size === 0) {
    throw new Error("no PMIC readings found in vcgencmd output");
  }

  const perRail: Record<string, number> = {};
  let rawWatts = 0;
  let rails = 0;
  for (const [rail, amps] of currents) {
    const volts = voltages.get(rail);
    if (volts === undefined) continue;
    const w = amps * volts;
    perRail[rail] = w;
    rawWatts += w;
    rails += 1;
  }

  if (rails === 0) {
    throw new Error("no rails with both current and voltage readings");
  }
  return { rawWatts, rails, perRail };
}

export interface PowerSample {
  /** Calibrated estimate in watts (what the graph shows). */
  watts: number;
  /** Raw PMIC sum in watts. NaN in demo mode. */
  rawWatts: number;
  /** True when read from the real PMIC, false for simulated data. */
  live: boolean;
  /** Human-readable reason when live == false. */
  note?: string;
}

/** Run vcgencmd and return its stdout, or null with a reason when unavailable. */
export function readPmicText(): { text: string } | { error: string } {
  try {
    const proc = Bun.spawnSync(["vcgencmd", "pmic_read_adc"], {
      timeout: 3000,
    });
    if (proc.exitCode !== 0) {
      const stderr = proc.stderr?.toString().trim();
      return {
        error:
          stderr ||
          `vcgencmd exited with code ${proc.exitCode} (need /dev/vcio_gencmd access?)`,
      };
    }
    return { text: proc.stdout.toString() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Take one live sample. Returns null-ish via error when PMIC is unreachable. */
export function sampleLive(): PowerSample | { error: string } {
  const res = readPmicText();
  if ("error" in res) return res;
  try {
    const { rawWatts } = parsePmicOutput(res.text);
    return { watts: calibrated(rawWatts), rawWatts, live: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Deterministic simulated load (~4-6 W) for development on machines without a
 * Pi 5 PMIC (containers, CI, non-Pi hosts). Pure function of time so it is
 * stable and testable.
 */
export function demoWatts(tSec: number): number {
  return (
    4.9 +
    0.55 * Math.sin(tSec / 7.5) +
    0.28 * Math.sin(tSec / 2.6 + 1.3) +
    0.1 * Math.sin(tSec / 0.9)
  );
}

/**
 * Mean of the last n samples (fewer while warming up); null when empty.
 * The TUI headline averages through this so the graph keeps full detail.
 */
export function avgLast(values: number[], n: number): number | null {
  const window = values.slice(-Math.max(1, Math.floor(n)));
  if (window.length === 0) return null;
  return window.reduce((a, b) => a + b, 0) / window.length;
}
