# Console runner

The same code as the demo, without a browser:

```bash
curl -O https://mikech76.github.io/mne-python/tools/notch_cli.mjs
node notch_cli.mjs recording.edf --json out.json --plot out.svg
node notch_cli.mjs recording.edf --device cpu --precision f64
node notch_cli.mjs recording.edf --device gpu
```

`--device gpu` needs Node with Playwright and a Chromium-based browser, because
Node has no WebGPU. The CPU path needs nothing but Node.

Options: `--line`, `--window`, `--overlap`, `--tolerance`, `--harmonics`,
`--device cpu|gpu`, `--precision f64|f32`, `--out`, `--json`, `--plot`.
