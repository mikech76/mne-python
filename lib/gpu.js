// GPU path: the per-channel least squares of one window runs on the GPU.
// The basis and its Gram inverse are built on the host (they are shared by all
// channels), so the GPU result is bit-comparable with the JS reference.

export async function initGPU() {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const info = adapter.info || {};
  return { device, adapter: info.description || info.vendor || "GPU" };
}

const WGSL = /* wgsl */ `
struct Params {
  n_win: u32,
  n_ch: u32,
  k: u32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> basis: array<f32>;   // k * n_win
@group(0) @binding(2) var<storage, read> gramInv: array<f32>;  // k * k
@group(0) @binding(3) var<storage, read> data: array<f32>;     // n_ch * n_win
@group(0) @binding(4) var<storage, read> taper: array<f32>;    // n_win
@group(0) @binding(5) var<storage, read_write> out: array<f32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let ch = gid.x;
  if (ch >= P.n_ch) { return; }
  let n = P.n_win;
  let k = P.k;
  var aty: array<f32, 8>;
  for (var a: u32 = 0u; a < k; a = a + 1u) {
    var acc: f32 = 0.0;
    let base = a * n;
    let row = ch * n;
    for (var i: u32 = 0u; i < n; i = i + 1u) {
      acc = acc + basis[base + i] * data[row + i];
    }
    aty[a] = acc;
  }
  var coef: array<f32, 8>;
  for (var a: u32 = 0u; a < k; a = a + 1u) {
    var acc: f32 = 0.0;
    for (var b: u32 = 0u; b < k; b = b + 1u) {
      acc = acc + gramInv[a * k + b] * aty[b];
    }
    coef[a] = acc;
  }
  let row = ch * n;
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    var fit: f32 = 0.0;
    for (var a: u32 = 0u; a < k; a = a + 1u) {
      fit = fit + coef[a] * basis[a * n + i];
    }
    out[row + i] = (data[row + i] - fit) * taper[i];
  }
}
`;

export function makeRunner(gpu) {
  const { device } = gpu;
  const module = device.createShaderModule({ code: WGSL });
  const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });

  return function runWindow({ basis, gramInv, data, taper, nWin, nCh }) {
    const k = basis.length / nWin;
    const uniforms = new Uint32Array([nWin, nCh, k, 0]);
    const buf = (arr, usage) => {
      const b = device.createBuffer({ size: arr.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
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
    pass.dispatchWorkgroups(Math.ceil(nCh / 64));
    pass.end();
    const read = device.createBuffer({
      size: data.byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    encoder.copyBufferToBuffer(bOut, 0, read, 0, data.byteLength);
    device.queue.submit([encoder.finish()]);
    return read.mapAsync(GPUMapMode.READ).then(() => {
      const result = new Float32Array(read.getMappedRange().slice(0));
      read.unmap();
      for (const b of [u, bBasis, bGram, bData, bTaper, bOut, read]) b.destroy();
      return result;
    });
  };
}
