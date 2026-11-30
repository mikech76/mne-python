"""Benchmark line-noise removal methods for ``notch_filter``.

Run from the repository root::

    python benchmark_notch.py

The script works on an unpatched checkout as well: the ``regression`` rows are
printed only when ``notch_filter`` supports that method, and the other rows
always run.  All data are synthetic, so the numbers are reproducible anywhere.

Two scenarios are printed, matching the tables in the issue:

    stable   the line is exactly at 60 Hz
    drift    the line drifts from 60.00 to 59.97 Hz over the recording, and a
             5 uV component at 59.4 Hz (with its own phase per channel) is
             present next to it

All methods run single-threaded (``n_jobs=1``), since the regression method
is single-threaded and the parallel dispatch overhead dominates at this size.

For each method:
    time      seconds for one call
    residual  mean power in a narrow band around the line after filtering
    tone      remaining amplitude of the 59.4 Hz component, in percent
"""

from __future__ import annotations

import time

import numpy as np

from mne.filter import notch_filter

SFREQ = 250.0
N_CHANNELS = 64
N_MINUTES = 20
LINE_HZ = 60.0
TONE_HZ = 59.4
SEED = 42


def make_data(drift=0.0, tone=False):
    rng = np.random.default_rng(SEED)
    n_times = int(SFREQ * 60 * N_MINUTES)
    t = np.arange(n_times) / SFREQ
    phase = 2 * np.pi * np.cumsum(LINE_HZ - drift * (t / t[-1])) / SFREQ
    data = rng.standard_normal((N_CHANNELS, n_times)) * 20e-6
    data += 5e-6 * np.sin(phase) + 2e-6 * np.sin(2 * phase)
    if tone:
        shift = rng.uniform(0, 2 * np.pi, size=(N_CHANNELS, 1))
        data += 5e-6 * np.sin(2 * np.pi * TONE_HZ * t + shift)
    return data


def band_power(data, freq, bw=3):
    spectrum = np.abs(np.fft.rfft(data, axis=1)) ** 2
    index = int(round(freq / (SFREQ / data.shape[1])))
    return float(np.mean(spectrum[:, index - bw:index + bw + 1].sum(axis=1)))


def tone_amplitude(data):
    t = np.arange(data.shape[1]) / SFREQ
    proj = data @ np.exp(-2j * np.pi * TONE_HZ * t) / data.shape[1]
    return float(np.mean(np.abs(proj)))


def scenario(name, data, methods):
    line_before = band_power(data, LINE_HZ)
    tone_before = tone_amplitude(data)
    print(f"\n== {name}: {N_CHANNELS} channels x {N_MINUTES} min at "
          f"{SFREQ:.0f} Hz, line power before {line_before:.2e}")
    print(f"{'method':<16}{'time':>9}{'residual':>12}{'tone kept':>12}")
    for method in methods:
        start = time.perf_counter()
        try:
            out = notch_filter(
                data, SFREQ, [LINE_HZ], method=method, n_jobs=1, verbose=False)
        except Exception as exc:  # method not available in this version
            print(f"{method:<16}  skipped: {exc}")
            continue
        elapsed = time.perf_counter() - start
        residual = band_power(out, LINE_HZ)
        kept = 100 * tone_amplitude(out) / tone_before
        print(f"{method:<16}{elapsed:8.2f}s{residual:12.2e}{kept:11.1f}%")


def main():
    methods = ["fft", "spectrum_fit"]
    try:  # the regression method exists only with the patch applied
        notch_filter(np.zeros((2, 1000)), SFREQ, [LINE_HZ],
                     method="regression", verbose=False)
    except Exception:
        pass
    else:
        methods.append("regression")

    scenario("stable line", make_data(), methods)
    scenario("drifting line", make_data(drift=0.03, tone=True), methods)


if __name__ == "__main__":
    main()
