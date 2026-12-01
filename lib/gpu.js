// GPU path: the per-channel least squares of a *batch* of windows runs in one
// dispatch. v1 launched one dispatch per window and spent most of its time on
// buffer creation and readback; batching divides that overhead by the batch
// size.
//
// The basis and its Gram inverse differ per window (the line frequency is
// estimated per window), so they are packed per window as well.

export async function initGPU() {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const info = adapter.info || {};
  return { device, adapter: info.description || info.vendor || "GPU", info };
}

const WGSL = /* wgsl */ `
struct Params {
  n_win: u32,
  n_ch: u32,
  k: u32,
  n_batch: u32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> basis: array<f32>;    // n_batch * k * n_win
@group(0) @binding(2) var<storage, read> gramInv: array<f32>;  // n_batch * k * k
@group(0) @binding(3) var<storage, read> data: array<f32>;     // n_batch * n_ch * n_win
@group(0) @binding(4) var<storage, read> taper: array<f32>;    // n_win
@group(0) @binding(5) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = gid.y;
  if (w >= P.n_batch) { return; }
  let ch = gid.x;
  if (ch >= P.n_ch) { return; }

  let n = P.n_win;
  let k = P.k;
  let basisBase = w * k * n;
  let gramBase = w * k * k;
  let row = (w * P.n_ch + ch) * n;

  var aty: array<f32, 32>;
  for (var a: u32 = 0u; a < k; a = a + 1u) {
    var acc: f32 = 0.0;
    let base = basisBase + a * n;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      acc = acc + basis[base + i] * data[row + i];
    }
    aty[a] = acc;
  }

  var coef: array<f32, 32>;
  for (var a: u32 = 0u; a < k; a = a + 1u) {
    var acc: f32 = 0.0;
    for (var b: u32 = 0u; b < k; b = b + 1u) {
      acc = acc + gramInv[gramBase + a * k + b] * aty[b];
    }
    coef[a] = acc;
  }
  // the offset is fitted but never subtracted, same as the reference
  coef[0] = 0.0;

  for (var i: u32 = 0u; i < n; i = i + 1u) {
    var fit: f32 = 0.0;
    for (var a: u32 = 0u; a < k; a = a + 1u) {
      fit = fit + coef[a] * basis[basisBase + a * n + i];
    }
    out[row + i] = (data[row + i] - fit) * taper[i];
  }
}
`;

export function makeBatchRunner(gpu) {
  const { device } = gpu;
  const module = device.createShaderModule({ code: WGSL });
  const pipeline = device.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });

  return async function runBatch({ basis, gramInv, data, taper, nWin, nCh, nBatch }) {
    const k = basis.length / (nBatch * nWin);
    const uniforms = new Uint32Array([nWin, nCh, k, nBatch]);
    const buf = (arr, usage) => {
      const b = device.createBuffer({
        size: arr.byteLength,
        usage: usage | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(b, 0, arr);
      return b;
    };
    const u = buf(uniforms, GPUBufferUsage.UNIFORM);
    const bBasis = buf(basis, GPUBufferUsage.STORAGE);
    const bGram = buf(gramInv, GPUBufferUsage.STORAGE);
    const bData = buf(data, GPUBufferUsage.STORAGE);
    const bTaper = buf(taper, GPUBufferUsage.STORAGE);
    const bOut = device.createBuffer({
      size: data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: u } },
        { binding: 1, resource: { buffer: bBasis } },
        { binding: 2, resource: { buffer: bGram } },
        { binding: 3, resource: { buffer: bData } },
        { binding: 4, resource: { buffer: bTaper } },
        { binding: 5, resource: { buffer: bOut } },
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(nCh / 64), nBatch);
    pass.end();
    const read = device.createBuffer({
      size: data.byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyBufferToBuffer(bOut, 0, read, 0, data.byteLength);
    device.queue.submit([encoder.finish()]);

    await read.mapAsync(GPUMapMode.READ);
    const result = new Float32Array(read.getMappedRange().slice(0));
    read.unmap();
    for (const b of [u, bBasis, bGram, bData, bTaper, bOut, read]) b.destroy();
    return result;
  };
}


// Frequency scan on the GPU: for every (window, candidate delta) pair compute
// the power at the line frequency and its harmonics. The CPU scan was 83 % of
// the whole run, and it is a pure correlation, which is what a GPU is for.
const WGSL_ESTIMATE = /* wgsl */ `
struct Params {
  n_win: u32,
  n_delta: u32,
  n_batch: u32,
  n_harm: u32,
  sfreq: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> tapered: array<f32>;  // n_batch * n_win
@group(0) @binding(2) var<storage, read> deltas: array<f32>;   // n_delta
@group(0) @binding(3) var<storage, read_write> power: array<f32>; // n_batch * n_delta
@group(0) @binding(4) var<storage, read> nominal: array<f32>;  // n_batch

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = gid.y;
  let d = gid.x;
  if (w >= P.n_batch || d >= P.n_delta) { return; }

  let n = P.n_win;
  let base = w * n;
  let f0 = nominal[w] + deltas[d];
  var total: f32 = 0.0;

  for (var h: u32 = 1u; h <= P.n_harm; h = h + 1u) {
    let omega = 6.283185307179586 * f0 * f32(h) / P.sfreq;
    let cw = cos(omega);
    let sw = sin(omega);
    var c: f32 = 1.0;
    var s: f32 = 0.0;
    var re: f32 = 0.0;
    var im: f32 = 0.0;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      let v = tapered[base + i];
      re = re + v * c;
      im = im - v * s;
      let nc = c * cw - s * sw;
      s = s * cw + c * sw;
      c = nc;
    }
    total = total + re * re + im * im;
  }
  power[w * P.n_delta + d] = total;
}
`;

export function makeEstimator(gpu) {
  const { device } = gpu;
  const module = device.createShaderModule({ code: WGSL_ESTIMATE });
  const pipeline = device.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });

  return async function estimateBatch({ tapered, nWin, nBatch, deltas, nominal, sfreq, harmonics }) {
    // nominal may be a scalar (first pass) or one value per window (refinement)
    const nominals = typeof nominal === "number" ? new Float32Array(nBatch).fill(nominal) : nominal;
    const uniforms = new Float32Array(8);
    const u32 = new Uint32Array(uniforms.buffer);
    u32[0] = nWin;
    u32[1] = deltas.length;
    u32[2] = nBatch;
    u32[3] = typeof harmonics === "number" ? harmonics : harmonics.length;
    uniforms[4] = sfreq;

    const buf = (arr, usage) => {
      const b = device.createBuffer({ size: arr.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, arr);
      return b;
    };
    const u = buf(uniforms, GPUBufferUsage.UNIFORM);
    const bTapered = buf(tapered, GPUBufferUsage.STORAGE);
    const bDeltas = buf(deltas, GPUBufferUsage.STORAGE);
    const bNominal = buf(nominals, GPUBufferUsage.STORAGE);
    const outBytes = nBatch * deltas.length * 4;
    const bOut = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: u } },
        { binding: 1, resource: { buffer: bTapered } },
        { binding: 2, resource: { buffer: bDeltas } },
        { binding: 3, resource: { buffer: bOut } },
        { binding: 4, resource: { buffer: bNominal } },
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(deltas.length / 64), nBatch);
    pass.end();
    const read = device.createBuffer({ size: outBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    encoder.copyBufferToBuffer(bOut, 0, read, 0, outBytes);
    device.queue.submit([encoder.finish()]);

    await read.mapAsync(GPUMapMode.READ);
    const result = new Float32Array(read.getMappedRange().slice(0));
    read.unmap();
    for (const b of [u, bTapered, bDeltas, bNominal, bOut, read]) b.destroy();
    return result;
  };
}


// Everything the filter needs from the GPU in one object: the batched
// projection and the batched frequency scan.
export function makeRunnerSuite(gpu) {
  return { runBatch: makeBatchRunner(gpu), estimateBatch: makeEstimator(gpu) };
}
