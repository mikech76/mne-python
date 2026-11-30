# Line-noise removal in the browser

A browser demo of the `method="regression"` line-noise filter proposed for
[`mne.filter.notch_filter`](https://github.com/mne-tools/mne-python/issues/14392).
The method is described in the issue; this page runs the same maths on an EDF
file inside the browser, with no upload and no installation.

**Live:** https://mikech76.github.io/mne-python/

## What it does

1. Reads an EDF file locally (the sample is 8 channels × 20 s at 250 Hz).
2. Splits the signal into 5 s windows with 50 % overlap.
3. In each window, fits offset + cos/sin at the line frequency and its
   harmonics across all channels at once, and subtracts the sinusoids.
4. Combines the windows with a Hann taper.
5. Shows the spectrum and the waveform before/after, the residual line power,
   and how long it took.

Two paths, selected automatically:

- **WGSL compute shader** when WebGPU is available (one workgroup per window);
- **plain JS** otherwise, and for the parity check in `test/e2e.mjs`.

## Numbers on the sample

| path | residual at 60 Hz | rate |
|---|---:|---:|
| JS (CPU) | 5.8e-15 | 204× realtime |
| WGSL (GPU) | 5.8e-15 | 98× realtime |

The GPU path is slower on 20 s of 8 channels — the dispatch overhead per window
is larger than the arithmetic. It wins on long, many-channel recordings, where
the per-window cost stops dominating.

## Tests

```bash
node test/edf.test.mjs    # parser vs MNE, 1e-12 V
node test/parity.mjs      # JS vs the Python reference implementation
node test/e2e.mjs         # Edge, GPU and CPU paths, residual check
```

`tools/make_edf.py` writes the sample file; `docs/samples/demo.edf` is generated
by it.

## Layout

```
demo/
  index.html, app.js, styles.css
  lib/edf.js      EDF reader (field-major header, int16 records)
  lib/notch.js    the algorithm, JS reference
  lib/gpu.js      WGSL kernel and buffer plumbing
  lib/chart.js    spectrum and waveform
  lib/i18n.js     EN / RU
  samples/demo.edf
```
