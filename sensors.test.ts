import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearSensorCache, demoTempC, readSensors } from "./sensors.ts";
import { renderFrame } from "./tui.ts";

afterEach(() => clearSensorCache());

function fakeSys(entries: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "nonawatt-sys-"));
  for (const [rel, content] of Object.entries(entries)) {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

describe("readSensors", () => {
  test("parses hwmon temp (millidegree) and fan rpm by device name", () => {
    const root = fakeSys({
      "class/hwmon/hwmon7/name": "cpu_thermal\n",
      "class/hwmon/hwmon7/temp1_input": "46850\n",
      "class/hwmon/hwmon3/name": "pwmfan\n",
      "class/hwmon/hwmon3/fan1_input": "3120\n",
    });
    try {
      expect(readSensors(root)).toEqual({ tempC: 46.85, fanRpm: 3120 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("falls back to thermal_zone0 and tolerates a missing fan", () => {
    const root = fakeSys({
      "class/hwmon/hwmon0/name": "nvme\n",
      "class/thermal/thermal_zone0/temp": "51234\n",
    });
    try {
      expect(readSensors(root)).toEqual({ tempC: 51.234, fanRpm: null });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("returns nulls when sysfs is absent", () => {
    expect(readSensors("/nonexistent-root-xyz")).toEqual({
      tempC: null,
      fanRpm: null,
    });
  });
});

describe("LIVE line sensors", () => {
  const base = {
    history: [4.0, 4.25, 4.5],
    rawWatts: 3.9,
    live: true,
    width: 80,
    height: 22,
    intervalMs: 1000,
  };

  test("shows temperature and fan speed when available", () => {
    const f = renderFrame({ ...base, tempC: 46.85, fanRpm: 3120 });
    expect(f).toContain("46.9°C");
    expect(f).toContain("3120 rpm");
  });

  test("omits both when unavailable", () => {
    const f = renderFrame({ ...base, tempC: null, fanRpm: null });
    expect(f).not.toContain("°C");
    expect(f).not.toContain("rpm");
  });
});

describe("demoTempC", () => {
  test("stays in a plausible SoC band and is deterministic", () => {
    expect(demoTempC(3.0)).toBe(demoTempC(3.0));
    for (let t = 0; t < 120; t += 0.5) {
      const w = demoTempC(t);
      expect(w).toBeGreaterThan(40);
      expect(w).toBeLessThan(55);
    }
  });
});
