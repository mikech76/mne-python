// Minimal EDF reader: header + random access to data records.
// The signal header is written field by field across signals (labels for all
// signals, then transducers for all signals, ...), which is what EDF writers
// and MNE's reader both do.

const HEADER = 256;

function num(text) {
  const v = parseInt(text, 10);
  return Number.isFinite(v) ? v : 0;
}

function readStrings(view, offset, count, width) {
  const out = [];
  const decoder = new TextDecoder("latin1");
  for (let i = 0; i < count; i++) {
    out.push(decoder.decode(new Uint8Array(view, offset + i * width, width)));
  }
  return out;
}

export function parseEdf(buffer) {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder("latin1");
  const head = decoder.decode(bytes.subarray(0, HEADER));
  const bytesHeader = num(head.substring(184, 192).trim());
  const nRecords = num(head.substring(236, 244).trim());
  const recordSeconds = parseFloat(head.substring(244, 252));
  const nSignals = num(head.substring(252, 256).trim());
  if (!nSignals) throw new Error("not an EDF file");

  let at = HEADER;
  const labels = readStrings(buffer, at, nSignals, 16).map((s) => s.trim());
  at += 16 * nSignals;
  at += 80 * nSignals; // transducer
  const dims = readStrings(buffer, at, nSignals, 8).map((d) => d.trim());
  at += 8 * nSignals;
  const pmin = readStrings(buffer, at, nSignals, 8).map(parseFloat);
  at += 8 * nSignals;
  const pmax = readStrings(buffer, at, nSignals, 8).map(parseFloat);
  at += 8 * nSignals;
  const dmin = readStrings(buffer, at, nSignals, 8).map(parseFloat);
  at += 8 * nSignals;
  const dmax = readStrings(buffer, at, nSignals, 8).map(parseFloat);
  at += 8 * nSignals;
  at += 80 * nSignals; // prefiltering
  const samplesPerRecord = readStrings(buffer, at, nSignals, 8).map((s) => num(s));

  const keep = labels
    .map((label, i) => ({ label, i }))
    .filter((s) => !/annotations/i.test(s.label));

  const unit = (i) => {
    const d = dims[i];
    if (d === "uV" || d === "µV" || d === "μV") return 1e-6;
    if (d === "mV") return 1e-3;
    return 1;
  };
  const scale = [];
  const offset = [];
  for (const { i } of keep) {
    const lo = pmin[i] * unit(i);
    const hi = pmax[i] * unit(i);
    const k = (hi - lo) / ((dmax[i] - dmin[i]) || 1);
    scale.push(k);
    offset.push(lo - dmin[i] * k);
  }

  // the record holds *every* signal, annotation channels included, so the
  // stride must count all of them even though we do not decode those
  const recordSamples = samplesPerRecord.reduce((a, n) => a + n, 0);
  const channelOfSignal = new Array(nSignals).fill(undefined);
  keep.forEach((s, c) => { channelOfSignal[s.i] = c; });
  return {
    nSignals,
    nRecords,
    recordSeconds,
    recordBytes: recordSamples * 2,
    channelOfSignal,
    dataStart: bytesHeader,
    labels,
    samplesPerRecord,
    scale,
    offset,
    channels: keep.map((s) => s.i),
    nChannels: keep.length,
    samplesPerChannelRecord: keep.map((s) => samplesPerRecord[s.i]),
    durationSeconds: nRecords * recordSeconds,
    samplingRate: samplesPerRecord[keep[0].i] / recordSeconds,
  };
}

// Decode records [first, first + count) into one Float32Array per channel,
// already scaled to physical units (here: microvolts, as written).
export function readRecords(buffer, meta, first, count) {
  const perChannel = meta.samplesPerChannelRecord[0];
  const out = meta.channels.map(() => new Float32Array(count * perChannel));
  const view = new DataView(buffer);
  for (let r = 0; r < count; r++) {
    let pos = meta.dataStart + (first + r) * meta.recordBytes;
    for (let sig = 0; sig < meta.nSignals; sig++) {
      const n = meta.samplesPerRecord[sig];
      const c = meta.channelOfSignal[sig];
      if (c === undefined) {
        pos += n * 2; // annotation channel: skip its bytes
        continue;
      }
      const k = meta.scale[c];
      const b = meta.offset[c];
      const dst = out[c];
      const base = r * n;
      for (let i = 0; i < n; i++) {
        dst[base + i] = view.getInt16(pos, true) * k + b;
        pos += 2;
      }
    }
  }
  return out;
}
