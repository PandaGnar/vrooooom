# vrooooom

Engine sound for any EV with Bluetooth audio. Your phone works out the car's speed and
acceleration from GPS and its motion sensors, simulates an engine and gearbox to match, and
plays it through the car over Bluetooth.

**Try it: [vrooooom.chenjefferson.com](https://vrooooom.chenjefferson.com)** (open on your phone). Also at [pandagnar.github.io/vrooooom](https://pandagnar.github.io/vrooooom/).

1. Open the page on your phone (HTTPS, e.g. GitHub Pages) and pair the phone with the car.
2. Pick an engine and press **Start**. Allow location and motion.
3. Parked, with the cabin quiet, press **Calibrate delay**. The app revs the engine, listens
   with the phone's mic, and sets the Bluetooth delay. Or set it by ear with the slider.

Keep the volume low enough to hear sirens. Set everything up before you drive.

Engines are synthesised by [Engine_Sim](https://github.com/YigitSalihEmecen/Engine_Sim)
(MIT, copied unmodified in `vendor/engine-sim/`). You can also load your own recordings, named
like `on_3000.wav` and `off_6000.wav` (throttle on/off, rpm the loop was recorded at).

Tests: `npm test` (logic, Node) and `python3 test/browser.test.py .` (headless Chrome).
