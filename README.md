# edgecase-videogen

App for generating videos for my AI + Design thought leadership project, Edge Case.

Talk, and a 200 × 200 square of dots reacts to your voice. Two styles, picked in **Tune**:

- **Sand plate** (default): the dots are sand on an invisible black plate, seen in 3D, that vibrates with your voice. Sand jumps off the parts that shake and collects on the lines that stay still, drawing symmetric figures. **Pitch** picks the pattern (higher = more lines), **vowel sounds** ("oo", "ah", "ee") mix six pattern layers, **volume** sets how high sand jumps, each **syllable** sends a ring rolling out from the center, and **pace** sets how fast the patterns change. The first ~1.5 seconds of a take set the plate's personality: square, round or star-shaped, its symmetry, and which way the camera orbits.
- **Scatter**: the original flat version. **Pace** moves the action left/right, **pitch** up/down, **volume** sets how hard it pushes and how many dots go.

Stop talking and the dots slide back into a perfect square — or switch **Return to square** off and every take leaves its own shape. **Color** switches the whole app, and the videos, between pure black & white and green-phosphor monitor green.

Tap Stop and you get two finished videos from the same take:

- `edge-case-vertical-9x16.mp4`, 1080 × 1920 (Reels, Shorts, LinkedIn mobile)
- `edge-case-horizontal-16x9.mp4`, 1920 × 1080 (Substack, YouTube, LinkedIn desktop)

## Use it on your iPhone

1. Open **https://colesletten.github.io/edgecase-videogen/** in Safari.
2. Share → **Add to Home Screen**.
3. Open it from the home screen, tap once to start the mic, then tap the white button to record.

Best on iOS 26 or newer, which has the fast audio encoder built in. Older iOS versions fall back to a bundled audio encoder (slower, and not yet tested on a phone).

## Run it on your Mac

```bash
cd ec-video-gen-app
python3 -m http.server 8173
```

Then open http://localhost:8173 in Chrome or Safari. The mic works on `localhost` without a certificate.

Keyboard: `Space` record/stop · `H` hide UI · `R` reset the square · `S` switch style · `G` green / black & white · `C` calibrate · `D` debug.

## Hosting

The repo is served by GitHub Pages straight from `main` (no build step). Every push to `main` goes live in about a minute.

## Tuning

- Day-to-day: the **Tune** sheet in the app (saved on your device).
- Deeper changes: `js/config.js`. Every constant is there and commented.

## Export settings

H.264 High, yuv420p, constant 30 fps, ~16 Mbps · AAC-LC 48 kHz stereo (320 kbps where the device allows) · −14 LUFS with a −1.5 dBFS limiter · metadata at the front of the file (fast start). Each video runs on a few seconds after your last word so it ends on the settled square (or, with Return off, holds the finished shape).

The square is about 55% of the frame's short side. In the 9:16 video it sits between 34% and 66% of the height; the sand plate spreads further, to about 27–73%. Both stay clear of the top 15% and bottom 20% that Instagram and Shorts cover.

## Backup: `finish.sh`

Converts any raw recording into the same final MP4 settings with ffmpeg (`brew install ffmpeg` first):

```bash
./finish.sh my-recording.mov
```

## Files

| File | What it does |
| --- | --- |
| `index.html`, `styles.css` | The interface |
| `js/config.js` | All tunable constants |
| `js/main.js` | App flow: record, export, share, settings |
| `js/field.js` | Scatter style physics (seeded, deterministic) |
| `js/sand.js` | Sand plate style: vibration patterns, hopping sand, 3D camera, shadows |
| `js/engines.js` | Picks the engine for the chosen style |
| `js/renderer.js` | WebGL drawing, shared by preview and export |
| `js/analyzer.js` | Pitch, pace, loudness and syllable detection |
| `js/audio-input.js`, `js/capture-worklet.js` | Mic capture |
| `js/loudness.js` | −14 LUFS mastering + limiter |
| `js/exporter.js` | Offline render + MP4 encoding |
| `js/storage.js`, `js/opfs-worker.js` | Writes long videos to on-device storage instead of memory |
| `vendor/` | [Mediabunny](https://github.com/Vanilagy/mediabunny) (MP4 writing) and its AAC encoder add-on, MPL-2.0 |
| `tools/` | Icon generator and an analysis test (`node tools/test-analyzer.mjs`) |
