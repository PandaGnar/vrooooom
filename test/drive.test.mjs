import { makeFusion, makePedals, wantUpshift, findLag } from '../drive.js';
import { createMockContext, installGlobals } from './mock-audio.mjs';

let fail = 0;
const ok = (c, label, detail = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${label} ${detail}`); if (!c) fail++; };
const rand = (() => { let s = 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647) * 2 - 1; })();

// A drive: pull away, cruise, brake to a stop, sit.
const profile = t => t < 10 ? 2.7 * t : t < 25 ? 27 : t < 34 ? 27 - 3 * (t - 25) : 0;
const accelAt = t => t < 10 ? 2.7 : t < 25 ? 0 : t < 34 ? -3 : 0;

// 1. Fusion: phone mounted at a skewed angle, noisy accelerometer, GPS at 1 Hz lagging 0.8 s.
{
  const f = makeFusion(), fwd = [0.6, 0.64, -0.48]; // unit vector, arbitrary mount
  let errSum = 0, errN = 0, worst = 0;
  for (let t = 0; t < 40; t += 1 / 60) {
    const a = accelAt(t);
    f.motion(fwd.map(c => c * a + 0.4 * rand()), 1 / 60);
    if (Math.abs((t % 1)) < 1 / 120) f.gps(Math.max(0, profile(t - 0.8) + 0.3 * rand()), t * 1000);
    if (t > 12) { const e = Math.abs(f.speed - profile(t)); errSum += e; errN++; worst = Math.max(worst, e); }
  }
  ok(f.calibrated, 'fusion learns forward axis from any mount');
  ok(errSum / errN < 1.0, 'fusion tracks true speed', `mean err ${(errSum / errN).toFixed(2)} m/s, worst ${worst.toFixed(2)}`);
  ok(f.speed < 0.3, 'fusion settles to ~0 when stopped', f.speed.toFixed(2));
  f.gps(27, 50000); for (let t = 0; t < 15; t += 1 / 60) { f.motion([0.05, 0.05, 0], 1 / 60); f.lost(1 / 60); }
  ok(f.speed < 0.5, 'fusion eases to a stop when GPS is lost (no phantom drift)', f.speed.toFixed(2));
}

// 2. Pedal controller drives EngineSim along the profile.
{
  const mock = createMockContext(); installGlobals(mock.ctx);
  const { EngineSim } = await import('../vendor/engine-sim/engine-sim.js');
  for (const [engine, vehicle, turbo] of [['v8cross', 'muscle'], ['v8flat', 'supercar'], ['i6', 'sports'], ['i4', 'sports', true]]) {
    const sim = new EngineSim(mock.ctx, { engine, vehicle, turbo });
    await sim.start();
    const pedals = makePedals(), DT = 1 / 60;
    let err = 0, n = 0, maxRpm = 0, gears = new Set(), s, cruise, firstShiftRpm = 0;
    for (let t = 0; t < 40; t += DT) {
      s = sim.getState();
      const p = pedals(profile(t), s.speed, accelAt(t), DT);
      sim.setThrottle(p.throttle); sim.setBrake(p.brake);
      if (wantUpshift(s, Math.min(1, Math.max(accelAt(t) / 5, p.throttle * p.throttle)))) sim.shiftUp();
      if (t > 20 && t < 25) cruise = s;
      mock.advance(DT); sim.update(DT);
      if (s.gear === 1 && t < 15) firstShiftRpm = s.rpm;
      if (t > 3) { err += Math.abs(s.speed - profile(t)); n++; }
      maxRpm = Math.max(maxRpm, s.rpm); gears.add(s.gear);
    }
    ok(err / n < 2.0, `${engine}: sim speed tracks car`, `mean err ${(err / n).toFixed(2)} m/s`);
    ok(gears.size >= 3 && maxRpm < s.redline * 1.02, `${engine}: shifts and stays under redline`, `gears ${[...gears]} max ${maxRpm | 0}/${s.redline}`);
    ok(firstShiftRpm < s.redline * 0.75, `${engine}: doesn't rev out on a moderate pull`, `1→2 at ${firstShiftRpm | 0}/${s.redline} rpm`);
    ok(cruise.gear >= 4 && cruise.rpm < 3200, `${engine}: relaxed cruise at 97 km/h`, `gear ${cruise.gear} @ ${cruise.rpm | 0} rpm`);
    ok(s.speed < 0.5, `${engine}: comes to a stop`, `${s.speed.toFixed(2)} m/s`);
    sim.dispose();
  }
}

// 3. Delay finder: two revs, shifted by 37 envelope samples (185 ms at 200 Hz), in cabin noise.
{
  const ref = Array.from({ length: 700 }, (_, k) => (k > 40 && k < 100) || (k > 220 && k < 260) ? 1 : 0.1);
  const mic = ref.map((_, k) => 0.3 * (ref[k - 37] ?? 0.1) + 0.15 * Math.abs(rand()));
  const r = findLag(ref, mic, 120);
  ok(r.lag === 37 && r.score > 0.6, 'findLag recovers delay through noise', `lag ${r.lag}, score ${r.score.toFixed(2)}`);
}

process.exit(fail ? 1 : 0);
