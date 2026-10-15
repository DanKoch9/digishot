# Camera and gallery images

The website serves generated AVIF images with WebP fallbacks. Camera renders
retain transparency and use widths of 320, 640 and 928 pixels. Gallery cards use
centered 3:4 crops at 320, 640 and 960 pixels, preserving the existing visible
framing. Lightboxes use separate, uncropped 800 and 1600 pixel images, requested
only when a gallery card is opened. Original PNG/JPEG files and logos are retained.

Native lazy loading defers camera/card images until they approach the viewport.
Lightbox images load eagerly once selected. All generated image elements have
explicit dimensions, asynchronous decoding, and responsive `srcset`/`sizes`.

Generated images preserve the original basenames and change only the extension:
`assets/cameras/camera-pink.avif` and `assets/gallery/shot1.webp`, for example.
Full-size optimized images sit beside the original PNG/JPEG files. Smaller
camera sizes use `assets/cameras/320/` and `assets/cameras/640/`; gallery thumbnails
use `assets/gallery/thumbnails/320/`, `640/` and `960/`. The smaller lightbox
images use `assets/gallery/800/`. Each size has both AVIF and WebP files.

`public/_headers` permits browser caching with ETag revalidation for the camera
and gallery folders. Stable filenames are revalidated before reuse so replacing
an image does not leave visitors with a stale copy. Other assets and API
responses retain their existing caching behavior. See the
[Cloudflare static asset header documentation](https://developers.cloudflare.com/workers/static-assets/headers/).

## Regeneration

Generated files and references are committed, so the normal build remains a CSS
build and requires no Python packages. After replacing an original image:

```sh
python3 -m venv /tmp/digishot-image-tools
/tmp/digishot-image-tools/bin/pip install -r scripts/requirements-images.txt
/tmp/digishot-image-tools/bin/python scripts/optimize_images.py
```

Alternatively, with Pillow installed in your current Python environment, run
`npm run build:images`.

The generator writes images into the camera/gallery folders and refreshes the manifest in
`public/app.js` and the five static `<picture>` elements in `public/index.html`.
It applies EXIF orientation before removing metadata. Regeneration replaces the
generated AVIF/WebP versions while preserving originals. No image service or
runtime image transformation is required.

Run `node --test tests/frontend.test.mjs` to check candidate
files, original basenames, static references, and dynamic source switching. Inspect
camera edges and photo grain visually after changing encoding quality settings.
