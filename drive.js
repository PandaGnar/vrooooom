// Pure logic: no DOM, no Web Audio. Tested in test/drive.test.mjs.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Blends GPS speed (accurate, ~1 Hz, laggy) with phone acceleration (instant, drifts).
// The forward axis is learned by matching phone acceleration to GPS speed changes,
// so the phone can sit in any mount at any angle.
export function makeFusion() {
  let v = 0, a = 0, fwd = null, last = null;
  const sum = [0, 0, 0], learned = [0, 0, 0];
  let n = 0;
  return {
    get speed() { return v; },
    get accel() { return a; },
    get calibrated() { return !!fwd; },
    motion(acc, dt) { // acc: gravity-free [x,y,z] m/s² in the phone's frame
      sum[0] += acc[0]; sum[1] += acc[1]; sum[2] += acc[2]; n++;
      if (!fwd) return;
      a += (dot(acc, fwd) - a) * Math.min(1, dt * 8);
      v = Math.max(0, v + a * dt);
    },
    lost(dt) { // no GPS fix for a while (tunnel, garage): ease to a stop rather than drift
      a = 0; v *= Math.exp(-dt / 3);
    },
    gps(speed, t) { // speed m/s (null when unknown), t ms
      if (!(speed >= 0)) return;
      if (last && t > last.t) {
        const ga = (speed - last.s) / ((t - last.t) / 1000);
        if (n && Math.abs(ga) > 0.5) {
          for (let i = 0; i < 3; i++) learned[i] += (sum[i] / n) * ga;
          const len = Math.hypot(...learned);
          if (len > 3) fwd = learned.map(x => x / len);
        }
        if (!fwd) a = ga;
      }
      sum.fill(0); n = 0;
      last = { s: speed, t };
      v = fwd ? v + (speed - v) * 0.5 : speed;
      if (speed < 0.5) v = 0; // GPS says stopped: kill integration drift
    },
  };
}

// PI controller that works EngineSim's pedals so its simulated car tracks the real one.
// Lifting off (or regen braking) leaves the throttle closed, which the engine plays as overrun.
export function makePedals() {
  let i = 0;
  return (target, simSpeed, accel, dt) => {
    const e = target - simSpeed;
    i = clamp(i + e * dt * 0.05, 0, 0.3);
    if (target < 0.3) i = 0;
    return {
      throttle: clamp(0.12 * e + 0.15 * accel + i, 0, 1),
      brake: clamp(-0.25 * e - 0.05, 0, 1),
    };
  };
}

// EngineSim's own shift points are sporty (it holds 1st to 100 km/h on part throttle).
// Shift like a road car: early when gentle, near the redline only when the real car
// is pulling hard (demand 0..1, from measured acceleration: 1 = a hard EV launch).
export function wantUpshift(s, demand) {
  const r = s.gearRatios, low = Math.max(1800, s.idle * 2.2);
  if (s.shifting || s.gear < 1 || s.gear >= r.length) return false;
  const shiftAt = low + (s.redline * 0.92 - low) * demand * demand;
  return s.rpm > shiftAt && s.rpm * r[s.gear] / r[s.gear - 1] > low;
}

// Delay between two loudness envelopes (same rate), found by normalised cross-correlation.
// Returns { lag (in envelope samples), score (-1..1) }.
export function findLag(ref, mic, maxLag) {
  const mean = x => x.reduce((s, y) => s + y, 0) / x.length;
  const mr = mean(ref), mm = mean(mic);
  let best = { lag: 0, score: -1 };
  for (let lag = 0; lag <= maxLag; lag++) {
    let sxy = 0, sxx = 0, syy = 0;
    for (let k = 0; k + lag < mic.length && k < ref.length; k++) {
      const x = ref[k] - mr, y = mic[k + lag] - mm;
      sxy += x * y; sxx += x * x; syy += y * y;
    }
    const score = sxy / Math.sqrt(sxx * syy || 1);
    if (score > best.score) best = { lag, score };
  }
  return best;
}
