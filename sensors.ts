// Board sensors (Pi 5): CPU temperature and fan speed via hwmon sysfs.
//
// hwmon numbering varies across boots, so directories are resolved by their
// `name` file and cached. Everything degrades to null off-board
// (containers without those devices, non-Pi hosts) — callers omit nulls.
import { readdirSync, readFileSync } from "node:fs";

export interface BoardSensors {
  tempC: number | null;
  fanRpm: number | null;
}

function readNumber(path: string): number | null {
  try {
    const v = Number(readFileSync(path, "utf8").trim());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

const dirCache = new Map<string, string | null>();

function hwmonDir(name: string, sysRoot: string): string | null {
  const key = `${sysRoot}/${name}`;
  const hit = dirCache.get(key);
  if (hit !== undefined) return hit;
  let found: string | null = null;
  try {
    for (const entry of readdirSync(`${sysRoot}/class/hwmon`)) {
      try {
        if (
          readFileSync(
            `${sysRoot}/class/hwmon/${entry}/name`,
            "utf8",
          ).trim() === name
        ) {
          found = `${sysRoot}/class/hwmon/${entry}`;
          break;
        }
      } catch {
        // Unreadable entry — try the next one.
      }
    }
  } catch {
    // No sysfs at all (non-Pi host, minimal container).
  }
  dirCache.set(key, found);
  return found;
}

/** Test hook: forget cached hwmon resolutions. */
export function clearSensorCache(): void {
  dirCache.clear();
}

export function readSensors(sysRoot = "/sys"): BoardSensors {
  let tempC: number | null = null;
  const thermal = hwmonDir("cpu_thermal", sysRoot);
  if (thermal !== null) {
    const milli = readNumber(`${thermal}/temp1_input`);
    if (milli !== null) tempC = milli / 1000;
  }
  if (tempC === null) {
    const milli = readNumber(`${sysRoot}/class/thermal/thermal_zone0/temp`);
    if (milli !== null) tempC = milli / 1000;
  }

  let fanRpm: number | null = null;
  const fan = hwmonDir("pwmfan", sysRoot);
  if (fan !== null) fanRpm = readNumber(`${fan}/fan1_input`);

  return { tempC, fanRpm };
}

/**
 * Deterministic simulated SoC temperature (C) for dev machines without
 * hwmon, mirroring demoWatts: a slow drift plus faster wiggles.
 */
export function demoTempC(tSec: number): number {
  return (
    47 +
    2.5 * Math.sin(tSec / 9) +
    1.2 * Math.sin(tSec / 3.1 + 1) +
    0.4 * Math.sin(tSec / 0.7)
  );
}
