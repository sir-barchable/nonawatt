# AGENTS.md — nonawatt

Bun + TypeScript TUI showing live Raspberry Pi 5 power draw as a braille graph.

## Layout

- `index.ts` — CLI (`--demo/--once/--json/--interval/--window/--help`), sample
  loop, full-screen TTY handling. Carries a `#!/usr/bin/env bun` shebang;
  `package.json` `bin` points here.
- `power.ts` — `vcgencmd pmic_read_adc` parsing + USB-meter calibration
  (`real_W = pmic_W * 1.1451 + 0.5879`, per jfikar/RPi5-power). Pure functions.
- `sensors.ts` — SoC temp (`cpu_thermal`) + fan RPM (`pwmfan`) via hwmon
  sysfs, resolved by `name` (numbering varies per boot). Degrades to nulls
  off-board.
- `chart.ts` — pure charting: `brailleChart` (2×4 cells), `chartWithAxes`,
  `heatColor` (y-axis heat), `sparkline` (kept as a helper, not shown on
  screen).
- `tui.ts` — pure frame rendering: `renderFrame` (header + chart frame
  text), `paintFrame` (flicker-free repaint).
- `power.test.ts`, `sensors.test.ts` — bun:test suites.

## Domain facts

- PMIC sum: pair currents with voltages by rail name; ignore volt-only lines
  (`EXT5V_V`, `BATT_V`).
- Live power needs `/dev/vcio_gencmd` (video group on Pi OS). Without it the
  app shows DEMO watts but keeps real temp/fan whenever sysfs exists.
- History retention defaults to 3600 samples (far more than fits, so resizes
  stay populated). Axis `hi` must cover the same window the chart draws
  (`chartW*2` samples); the axis is zero-based (`lo = 0`).
- Deliberately removed, do not re-add without asking: on-screen sparkline,
  bottom help footer, axis time-span caption, `avg` on the LIVE line.

## Gates (run all three before finishing)

`bun check` (zero errors) · `bun test` (all pass) · `bun lint` (zero
problems). The two `eslint-disable-next-line`s carry their reasons — do not
strip them.

## Gotchas

- `strict` + `noUncheckedIndexedAccess` are on: guard every indexed access.
- File-edit tools may refuse paths with "more than one hard link" (the repo
  is bind-mirrored). Fall back to exact-match script edits via shell with
  uniqueness assertions, then re-verify with the gates.
- Keep `renderFrame` pure (content styling only); `paintFrame` owns
  cursor/clear/sync markers. Tests strip ANSI with an intentional
  control-char regex.
- Braille fill runs bottom-up within a cell (`fa > 3 - k`); the glyph and
  axis-corner tests pin this — run them after touching chart code.
- Sandbox limits seen here: no sudo, `bun link` fails (read-only global
  dir), `vcgencmd` fails without `/dev/vcio_gencmd`, but
  `/sys/class/hwmon` reads fine.
