# nonawatt

Live power-draw TUI for the Raspberry Pi 5.

## How it measures

On a Pi 5, `vcgencmd pmic_read_adc` reports per-rail currents (`*_A`) and
voltages (`*_V`) from the PMIC. Following the methodology of
[jfikar/RPi5-power](https://github.com/jfikar/RPi5-power), nonawatt sums I·V
over the rails that have **both** a current and a voltage reading (12
branches; volt-only lines such as `EXT5V_V`/`BATT_V` are ignored) and applies
that project's USB-meter calibration:

```
real_W = pmic_W * 1.1451 + 0.5879
```

## Install

Prebuilt binary for the Raspberry Pi 5 (Linux aarch64, no Bun/runtime needed)
from the [v0.2.0 release](https://github.com/sir-barchable/nonawatt/releases/tag/v0.2.0):

```bash
curl -LO https://github.com/sir-barchable/nonawatt/releases/download/v0.2.0/nonawatt-linux-arm64
curl -LO https://github.com/sir-barchable/nonawatt/releases/download/v0.2.0/nonawatt-linux-arm64.sha256
sha256sum -c nonawatt-linux-arm64.sha256
chmod +x nonawatt-linux-arm64
sudo install -m 0755 nonawatt-linux-arm64 /usr/local/bin/nonawatt
nonawatt
```

It will not run on x86_64 or 32-bit systems. For other platforms, run from
source below (watts will be DEMO/simulated off a Pi 5).

## Run

```bash
bun install
bun run index.ts            # fullscreen TUI, 1 sample/s, q/Esc/Ctrl-C to quit, Tab toggles metric
bun link && nonawatt        # same TUI via the package.json bin entry
bun run index.ts --demo     # simulated data (for dev machines without a PMIC)
bun run index.ts --once     # print one live reading and exit (exit 2 if no PMIC)
bun run index.ts --once --demo --json  # {"watts":5.17,"rawWatts":null,"live":false}
bun run index.ts --temp          # graph temperature instead of power
```

Flags: `-i, --interval N` sample period in ms (default 1000),
`-w, --window N` samples of history kept (default 3600 — deliberately far
more than fits, so wide terminals and later widening stay populated),
`--avg-window N` samples averaged into the headline value (default 10),
`-h, --help`.

The history graph renders one braille cell per two samples (2×4
sub-character resolution), heat-colored green → red along the y axis
(green low watts at the bottom, red high watts at the top).
With `--temp` (or the Tab key inside the TUI) the graph and axis switch to
°C (data-range scaled, since a 45–55 °C band would read flat on a
zero-based axis). The headline always lists watts, temp, and fan in that
order; the active metric is highlighted instead of being moved.

The status line also shows SoC temperature (`cpu_thermal`) and fan speed
(`pwmfan`) when the kernel exposes them, e.g. `· 46.9°C · 3120 rpm`.
Both are live sensor reads even in `--demo` mode (only the watts are
simulated there), and each is omitted where unavailable.

Live readings need `vcgencmd` device access (`/dev/vcio_gencmd`, usually via
the `video` group on Pi OS). Inside containers that device is typically
absent, so the TUI falls back to clearly-labelled DEMO data instead of
printing fake numbers.

## Check

```bash
bun test              # unit tests (PMIC parsing, calibration, sensors, TUI, repaint)
bun check             # typecheck
bun lint              # built-in lint
bun run format:check  # formatting (bun run format to fix)
```

The same gates are available as `bun run test|check|lint` via `package.json`.

## License

[MIT](LICENSE) © sir-barchable
