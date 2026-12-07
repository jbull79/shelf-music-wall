export interface MeterFrame { left: number; right: number; bands: number[] }

const N = 2048; const RATE = 48_000; const LO = 40; const HI = 16_000;
const hann = Float32Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));

function fft(re: Float64Array, im: Float64Array): void {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const ang = (-2 * Math.PI) / len; const wr = Math.cos(ang); const wi = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let cr = 1; let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k; const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci; const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti; re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

/** Interleaved stereo float32 samples in, one meter frame out. */
export function frameFrom(samples: Float32Array, bandCount = 48): MeterFrame {
  const frames = Math.floor(samples.length / 2);
  let sl = 0; let sr = 0;
  for (let i = 0; i < frames; i++) { const l = samples[i * 2]!; const r = samples[i * 2 + 1]!; sl += l * l; sr += r * r; }
  const left = frames ? Math.sqrt(sl / frames) : 0; const right = frames ? Math.sqrt(sr / frames) : 0;

  const re = new Float64Array(N); const im = new Float64Array(N);
  const start = Math.max(0, frames - N);
  for (let i = 0; i < N && start + i < frames; i++) {
    const f = start + i; re[i] = ((samples[f * 2]! + samples[f * 2 + 1]!) / 2) * hann[i]!;
  }
  fft(re, im);
  const mag = (k: number) => (Math.hypot(re[k]!, im[k]!) * 2) / N / 0.5;
  const bands: number[] = [];
  for (let b = 0; b < bandCount; b++) {
    const f0 = LO * Math.pow(HI / LO, b / bandCount); const f1 = LO * Math.pow(HI / LO, (b + 1) / bandCount);
    let k0 = Math.ceil((f0 * N) / RATE); let k1 = Math.floor((f1 * N) / RATE);
    if (k1 < k0) { k0 = k1 = Math.round((((f0 + f1) / 2) * N) / RATE); }
    let m = 0;
    for (let k = k0; k <= k1 && k < N / 2; k++) m = Math.max(m, mag(k));
    const db = 20 * Math.log10(Math.max(m, 1e-9));
    bands.push(Math.min(1, Math.max(0, (db + 70) / 70)));
  }
  return { left, right, bands };
}
