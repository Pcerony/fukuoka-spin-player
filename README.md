# ふくおかの足音 | iPhone spin player

A standalone exhibition audio player, independent of the Android NFC player. Intended public URL: [spin.heisei.space](https://spin.heisei.space/).

## Use on iPhone

1. Open the HTTPS page in a regular Safari tab. Tap **Enable motion** and allow motion access.
2. Stay online until the first download of 36 recordings finishes and the enable button disappears.
3. When **スマホを回してください / Spin the phone** is shown, give the phone a deliberate twist. Let it slow down before spinning again. A new spin interrupts the current recording and picks a different one.

Double-tap the center record to open the [3D sound map](https://voice.heisei.space/#/map).

If you deny access, tap **Enable motion** again. If Safari no longer prompts, review the site's motion permissions and reopen the page. After the first setup, reopen the same URL in the same Safari profile and tap **Enable motion** to play offline. Clearing website data or Safari evicting it removes the offline pack.

Keep Safari in the foreground and the screen on. The player requests a screen wake lock, but iOS may not grant it; check Auto-Lock on the exhibition phone. If the record moves but you hear nothing, check media volume and the audio output route. Verify Silent Mode behavior on the exhibition iPhone rather than relying on the switch to mute Web Audio.

## Tuning

| Query parameter | Default | Meaning |
| --- | --- | --- |
| `spin` | `180` | Rotation threshold in degrees per second |
| `sustain` | `250` | Milliseconds at or above the threshold |
| `cooldown` | `1500` | Minimum milliseconds between triggers |
| `debug` | Off | Set to `1` to show rotation speed and trigger count |

Example: `?spin=180&sustain=250&cooldown=1500&debug=1`. A new spin must follow a drop below 60% of the threshold (108 degrees per second by default).

## Development and Deployment

Run `node --test`. For a desktop preview, run `python3 -m http.server 8765 --bind 127.0.0.1 --directory dist` and open `http://localhost:8765/`. Use HTTPS for testing on an iPhone. The offline service worker does not work from a directly opened file.

The map uses [OpenStreetMap](https://www.openstreetmap.org/copyright) data (ODbL). To regenerate it, download the [map JSON](https://api.openstreetmap.org/api/0.6/map.json?bbox=130.356,33.591,130.368,33.600) and run `node scripts/render-dome-map.mjs <downloaded-json>` from the repository root.

GitHub Pages should serve the root of the `gh-pages` branch. For an authorized release, generate that branch from `main` with `git subtree split --prefix dist -b gh-pages`. The branch contains `CNAME` for `spin.heisei.space` and `.nojekyll`. Follow the repository owner's preview and approval rules before publishing; generating a branch does not publish it.

When changing shell assets, update their version together in `dist/index.html`, `dist/main.mjs`, `dist/style.css`, and `dist/sw.js`.
