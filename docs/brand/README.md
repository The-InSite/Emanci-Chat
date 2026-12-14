# Brand assets

Visual language follows [emanc.io](https://emanc.io): kraft paper, ink outlines, tape, a red postal stamp, stencil headings, typewriter body text.

| Token | Value |
|---|---|
| Kraft | `#D3AE7E` (dark `#B88B52`) |
| Ink | `#1B1A17` |
| Paper | `#FCF9F0` (second `#F1EBD9`) |
| Stamp red | `#C8321B` (deep `#7B1D0F`) |
| Tape | `#F8EEC4` |
| Headings | Stardos Stencil 700 |
| Body | Space Mono |

| File | Use |
|---|---|
| `assets/icon.svg` | Master mark (vector). App icon, org/repo avatar source |
| `assets/favicon.svg` | Simplified mark for 16–32 px |
| `assets/icon-512.png`, `icon-256.png`, `icon-180.png` | Avatars, marketplace listings, Apple touch icon |
| `assets/favicon-32.png`, `favicon-16.png` | Browser tabs |
| `assets/mascot.png` | The Emanci magpie carrying a parcel, from emanc.io (same owner). Used in the social preview |
| `assets/demo.gif` | Animated walkthrough (sample data) for the README and posts. Source `docs/brand/demo.html`, rebuilt by `sh docs/brand/demo.sh` |
| `assets/social-preview.png` (1280×640) | GitHub: repo **Settings → Social preview**, link cards |

`docs/brand/social-preview.html` is the source for the social image; `docs/brand/render.sh` regenerates every PNG with headless Chrome.
