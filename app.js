import { EngineSim } from './vendor/engine-sim/engine-sim.js';
import { makeFusion, makePedals, wantUpshift, findLag } from './drive.js';

const $ = id => document.getElementById(id);
const CARS = { // engine, chassis, turbo
  'Flat-plane V8 (supercar)': ['v8flat', 'supercar', false],
  'Cross-plane V8 (muscle)': ['v8cross', 'muscle', false],
  'Inline-6 (sports)': ['i6', 'sports', false],
  'Turbo inline-4 (sports)': ['i4', 'sports', true],
};
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
$('car').innerHTML = Object.keys(CARS).map(k => `<option>${k}</option>`).join('');
$('car').value = store.get('car') || $('car').value;
// Inside a framed page (e.g. a Claude page) sensors and the mic are blocked: open in demo mode.
if (window.self !== window.top) { $('demo').checked = true; $('calibrate').hidden = true; }

let ctx, sim, out, samples = null, calib = null, source = 'waiting for GPS', lastFix = 0;
const fusion = makeFusion(), pedals = makePedals();
const delay = () => +$('delay').value / 1000;
const showDelay = () => { $('delayVal').textContent = `${$('delay').value} ms`; store.set('delay', $('delay').value); };
$('delay').oninput = showDelay;

function setCar() {
  const [engine, vehicle, turbo] = CARS[$('car').value];
  store.set('car', $('car').value);
  sim.setEngineType(engine); sim.setVehicle(vehicle); sim.setTurbo(turbo);
}
$('car').onchange = () => sim && setCar();

$('start').onclick = async () => {
  $('start').disabled = true;
  const motionOk = typeof DeviceMotionEvent?.requestPermission === 'function'
    ? DeviceMotionEvent.requestPermission().catch(() => 'denied') : null; // iOS: must be called straight from the tap
  try { await begin(motionOk); } catch (e) { $('status').textContent = `Couldn't start: ${e.message}`; $('start').disabled = false; }
};

async function begin(motionOk) {
  ctx = new AudioContext({ latencyHint: 'playback' });
  if (navigator.audioSession) navigator.audioSession.type = 'playback'; // iOS: ignore the silent switch
  out = ctx.createGain(); out.connect(ctx.destination);
  sim = new EngineSim(ctx, { destination: out });
  sim.setPerspective('interior');
  setCar();
  await sim.start();
  $('delay').value = store.get('delay') ?? Math.round((ctx.outputLatency || 0.2) * 1000);
  showDelay();
  if ((await motionOk) === 'denied') source = 'motion denied: GPS only (laggier)';
  let lastMotion = 0;
  addEventListener('devicemotion', e => {
    const a = e.acceleration, now = performance.now();
    if (a?.x != null && lastMotion) fusion.motion([a.x, a.y, a.z], Math.min(0.1, (now - lastMotion) / 1000));
    lastMotion = now;
  });
  navigator.geolocation?.watchPosition(p => {
    fusion.gps(p.coords.speed, p.timestamp); lastFix = Date.now();
    source = fusion.calibrated ? 'GPS + motion' : lastMotion ? 'GPS (learning mount…)' : 'GPS only';
  }, e => { source = `GPS error: ${e.message}`; }, { enableHighAccuracy: true, maximumAge: 0 });
  navigator.wakeLock?.request('screen').catch(() => {});
  const wake = () => {
    const shown = document.visibilityState === 'visible';
    out.gain.setTargetAtTime(shown ? 1 : 0, ctx.currentTime, 0.1);
    if (shown) { ctx.resume().catch(() => {}); navigator.wakeLock?.request('screen').catch(() => {}); }
  };
  document.addEventListener('visibilitychange', wake);
  ctx.onstatechange = () => ctx.state !== 'running' && !calib && wake(); // phone call, Siri, nav prompt
  $('calibrate').disabled = false;
  requestAnimationFrame(loop);
}

// Demo: pull away, cruise, brake, wait. Lets you test at a desk.
const demo = t => (t %= 45, t < 10 ? [2.7 * t, 2.7] : t < 25 ? [27, 0] : t < 34 ? [27 - 3 * (t - 25), -3] : [0, 0]);

let last = 0, t0 = 0;
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.1, (now - (last || now)) / 1000); last = now;
  if (!dt) return;
  t0 += dt;
  const s = sim.getState();
  if (lastFix && Date.now() - lastFix > 5000) { fusion.lost(dt); source = 'GPS lost'; }
  let speed = fusion.speed, accel = fusion.accel, p;
  if ($('demo').checked) { [speed, accel] = demo(t0); source = 'demo drive'; }
  if (calib) p = { throttle: calib.throttle(now), brake: 1 };
  else {
    p = pedals(speed + accel * delay(), s.speed, accel, dt); // aim ahead by the audio delay
    // hold the gear when the sim car is falling behind (high throttle), like kickdown
    if (s.gear === 0 && !s.shifting) sim.setGear(1);
    if (wantUpshift(s, Math.min(1, Math.max(accel / 5, p.throttle * p.throttle)))) sim.shiftUp();
  }
  sim.setThrottle(p.throttle); sim.setBrake(p.brake); sim.update(dt);
  samples?.update(s.rpm, p.throttle);
  $('status').textContent = `${(speed * 3.6).toFixed(0)} km/h · ${s.rpm | 0} rpm · gear ${s.gear} · ${source}`;
}

// Calibrate with the engine itself: blip the revs in neutral, record the cabin with the mic,
// and line up the loudness of what we played with what came back.
$('calibrate').onclick = async () => {
  if (fusion.speed > 0.5 && !$('demo').checked) return ($('calMsg').textContent = 'Stop the car first.');
  $('calibrate').disabled = true; $('calMsg').textContent = 'Listening… keep quiet for 4 seconds.';
  let mic;
  try {
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const carMic = /bluetooth|hands-?free|headset|sco|car|tesla/i;
    mic = await navigator.mediaDevices.getUserMedia({ audio: raw });
    if (carMic.test(mic.getAudioTracks()[0].label)) { // try the phone's own mic instead
      const phone = (await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'audioinput' && d.label && !carMic.test(d.label));
      mic.getTracks().forEach(t => t.stop());
      if (!phone) throw new Error("the phone switched to the car's hands-free mic, which would measure the wrong link. Set the delay by ear.");
      mic = await navigator.mediaDevices.getUserMedia({ audio: { ...raw, deviceId: { exact: phone.deviceId } } });
    }
    const RATE = 200, W = Math.round(ctx.sampleRate / RATE), env = [[], []], acc = [0, 0];
    let k = 0;
    const src = ctx.createMediaStreamSource(mic), merge = ctx.createChannelMerger(2), proc = ctx.createScriptProcessor(2048, 2, 1);
    out.connect(merge, 0, 0); src.connect(merge, 0, 1); merge.connect(proc); proc.connect(ctx.destination);
    proc.onaudioprocess = e => {
      const [a, b] = [e.inputBuffer.getChannelData(0), e.inputBuffer.getChannelData(1)];
      for (let i = 0; i < a.length; i++) {
        acc[0] += a[i] * a[i]; acc[1] += b[i] * b[i];
        if (++k === W) { env[0].push(Math.sqrt(acc[0] / W)); env[1].push(Math.sqrt(acc[1] / W)); acc.fill(0); k = 0; }
      }
    };
    sim.setAutoShift(false);
    for (let i = 0; !sim.setGear(0); i++) { // wait out a gear change in progress
      if (i > 40) throw new Error("couldn't select neutral, try again.");
      await new Promise(r => setTimeout(r, 50));
    }
    const t = performance.now(), blips = [[300, 550], [1250, 1400], [2000, 2400]]; // uneven, so only one lag lines up
    calib = { throttle: now => blips.some(([a, b]) => now - t > a && now - t < b) ? 1 : 0 };
    await new Promise(r => setTimeout(r, 4000));
    calib = null; sim.setAutoShift(true);
    proc.disconnect(); merge.disconnect(); src.disconnect(); out.disconnect(merge);
    const { lag, score } = findLag(env[0], env[1], RATE); // up to 1 s
    const inLatency = mic.getAudioTracks()[0].getSettings().latency || 0;
    if (score < 0.5) throw new Error(`couldn't hear the engine clearly (match ${score.toFixed(2)}). Turn the volume up, or set the delay by ear.`);
    $('delay').value = Math.max(0, Math.round((lag / RATE - inLatency) * 1000)); showDelay();
    $('calMsg').textContent = `Measured ${$('delay').value} ms (match ${score.toFixed(2)}).`;
  } catch (e) {
    calib = null; sim.setAutoShift(true);
    $('calMsg').textContent = `Calibration failed: ${e.message}`;
  } finally {
    mic?.getTracks().forEach(t => t.stop());
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    ctx.resume(); $('calibrate').disabled = false;
  }
};

// Your own recordings: name files like on_3000.wav / off_6000.wav (throttle on/off, recorded rpm).
$('files').onchange = async e => {
  if (!ctx) return ($('fileMsg').textContent = 'Press Start first.');
  const loops = [];
  for (const f of e.target.files) {
    const m = f.name.toLowerCase().match(/(?:^|[^a-z])(on|off)[^a-z\d]*(\d{3,5})/);
    if (!m) continue;
    const src = ctx.createBufferSource(), gain = ctx.createGain();
    src.buffer = await ctx.decodeAudioData(await f.arrayBuffer());
    src.loop = true; gain.gain.value = 0;
    src.connect(gain).connect(out); src.start();
    loops.push({ on: m[1] === 'on', rpm: +m[2], src, gain });
  }
  if (!loops.length) return ($('fileMsg').textContent = 'No files named like on_3000.wav / off_6000.wav.');
  samples?.stop();
  samples = makeSamples(loops);
  sim.setVolume(0);
  $('fileMsg').textContent = `Using ${loops.length} recordings. Reload the page to go back to the synthesised engine.`;
};

function makeSamples(loops) {
  let thr = 0;
  return {
    update(rpm, throttle) {
      thr += (throttle - thr) * 0.15;
      for (const on of [true, false]) {
        const set = loops.filter(l => l.on === on).sort((a, b) => a.rpm - b.rpm);
        if (!set.length) continue;
        const hi = set.findIndex(l => l.rpm >= rpm), j = hi < 0 ? set.length - 1 : hi, i = Math.max(0, j - 1);
        const w = i === j ? 1 : Math.min(1, Math.max(0, (rpm - set[i].rpm) / (set[j].rpm - set[i].rpm)));
        const level = loops.some(l => l.on !== on) ? (on ? thr : 1 - thr) : 1;
        set.forEach((l, n) => {
          l.gain.gain.setTargetAtTime((n === j ? w : n === i ? 1 - w : 0) * level, ctx.currentTime, 0.03);
          l.src.playbackRate.setTargetAtTime(Math.max(100, rpm) / l.rpm, ctx.currentTime, 0.03);
        });
      }
    },
    stop() { loops.forEach(l => l.src.stop()); },
  };
}
