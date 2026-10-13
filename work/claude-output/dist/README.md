# Missing image assets (placeholders needed)

The original build references these files, but they are **not in the repo**. Drop them into this
`public/` folder (served from site root) before deploying. The build succeeds without them
(images will 404 at runtime).

## Camera renders (3D, transparent PNG) – `public/`
Used by `src/data/variants.js` (`cameraRenders`, referenced *without* leading slash, e.g. `camera-pink.png`):

| File | Edition |
| --- | --- |
| `camera-pink.png` | Blush (pink) |
| `camera-white.png` | Retro White |
| `camera-brown.png` | Classic (brown) |
| `camera-purple.png` | Purple |
| `camera-black.png` | Noir (black) |

Also preloaded in `index.html` (not used by any component): `camera-green.png`, `camera-blue.png`, `camera-red.png`.

## Logos – `public/`
Used in `src/components/Logo.jsx` (relative path, no leading slash):

- `logo.png` – shown in light theme
- `logo-dark.png` – shown in dark theme

## Gallery photos – `public/gallery/`
Used by `src/data/gallery.js` (3:4 portrait crop):

- `gallery/shot1.jpg`
- `gallery/shot2.jpg`
- `gallery/shot3.jpg`
- `gallery/shot4.jpg`

## Notes
- Image paths in the bundle that have no leading slash (`camera-*.png`, `logo*.png`) resolve
  relative to the page URL – fine at the site root.
- No favicon file is needed (inline SVG data-URI in `index.html`).
