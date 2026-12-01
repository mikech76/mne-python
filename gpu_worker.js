// Headless worker for `notch_cli.mjs --device gpu`: reads a job from the CLI's
// local server, runs the same WebGPU path as the demo, posts the result back.

import { notchRegressionGPU } from "./lib/notch.js";
import { initGPU, makeRunnerSuite } from "./lib/gpu.js";

const params = new URLSearchParams(location.search);
const jobUrl = params.get("job");

try {
  const gpu = await initGPU();
  if (!gpu) throw new Error("WebGPU is not available in this browser");

  const job = await (await fetch(jobUrl)).json();
  const raw = await (await fetch(job.dataUrl)).arrayBuffer();
  const data = new Float32Array(raw);
  const channels = Array.from({ length: job.channels }, (_, c) =>
    data.subarray(c * job.samples, (c + 1) * job.samples),
  );

  const t0 = performance.now();
  const clean = await notchRegressionGPU(channels, job.sfreq, job.line, makeRunnerSuite(gpu), job.options);
  const seconds = (performance.now() - t0) / 1000;

  const out = new Float32Array(job.channels * job.samples);
  clean.forEach((ch, c) => out.set(ch, c * job.samples));
  await fetch("/result", {
    method: "POST",
    body: out.buffer,
    headers: { "x-seconds": seconds.toFixed(4), "x-device": gpu.adapter || "gpu" },
  });
  window.__done = true;
} catch (error) {
  window.__error = String(error && error.message ? error.message : error);
}
