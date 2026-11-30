# Headless Chrome: demo drive + calibration against a fake mic that hears the output 250 ms late.
import subprocess, sys, time
from playwright.sync_api import sync_playwright
srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765'], cwd=sys.argv[1], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)
FAKE_MIC = """
const cg = AudioContext.prototype.createGain; let first;
AudioContext.prototype.createGain = function () { const g = cg.call(this); if (!first) { first = g; window.__out = g; } return g; };
navigator.mediaDevices.getUserMedia = async () => {
  const ctx = window.__out.context, d = ctx.createDelay(1), dst = ctx.createMediaStreamDestination();
  d.delayTime.value = 0.25; window.__out.connect(d).connect(dst); return dst.stream;
};"""
fail = 0
def ok(c, label):
    global fail; print('PASS' if c else 'FAIL', label); fail += not c
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
        pg = b.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: m.type == 'error' and errs.append(m.text))
        pg.add_init_script(FAKE_MIC)
        pg.goto('http://localhost:8765/'); pg.check('#demo'); pg.click('#start')
        seen = []
        for _ in range(14): time.sleep(1); seen.append(pg.text_content('#status'))
        print('\n'.join(seen[::3]))
        rpms = [int(s.split(' · ')[1].split()[0]) for s in seen]; gears = {s.split('gear ')[1].split()[0] for s in seen}
        ok(max(rpms) > 2000, 'demo drive revs the engine'); ok(len(gears) >= 3, f'demo drive shifts gears {sorted(gears)}')
        pg.uncheck('#demo'); pg.click('#calibrate'); time.sleep(5.5)
        msg = pg.text_content('#calMsg'); print(msg, pg.input_value('#delay'))
        ok(250 <= int(pg.input_value('#delay')) <= 300, 'calibration measures the 250 ms fake delay (+ input buffering)')
        ok(not errs, f'no page errors {errs}')
        b.close()
finally:
    srv.terminate()
sys.exit(1 if fail else 0)
