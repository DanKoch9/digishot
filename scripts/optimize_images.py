#!/usr/bin/env python3
"""Generate responsive product/gallery images and update their static references.

Install scripts/requirements-images.txt first. Original PNGs live in src/assets/;
gallery JPG sources live in the private, gitignored .workfiles/assets/gallery/.
Generated files are committed so ordinary CSS builds need no Python dependencies.
"""

from html import escape
from io import BytesIO
import json
from pathlib import Path
import re

from PIL import Image, ImageOps, features


ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / 'public'
OUTPUT = PUBLIC / 'assets'
ORIGINALS = ROOT / 'src' / 'assets'
GALLERY_ORIGINALS = ROOT / '.workfiles' / 'assets' / 'gallery'
CAMERA_SIZES = (
    'auto, (min-width: 1124px) 440px, '
    '(min-width: 1024px) calc(50vw - 122px), '
    '(min-width: 640px) 440px, (min-width: 482px) 400px, calc(100vw - 82px)'
)
GALLERY_SIZES = (
    'auto, (min-width: 1280px) 284px, (min-width: 1024px) calc(25vw - 36px), '
    '(min-width: 768px) calc(25vw - 29px), '
    '(min-width: 640px) calc(50vw - 36px), calc(50vw - 24px)'
)
CAMERA_WIDTHS = [320, 384, 480, 640, 768, 928]
GALLERY_WIDTHS = [192, 256, 320, 384, 480, 640, 960]
LOGO_WIDTHS = [144, 288, 432]
LIGHTBOX_SIZES = (
    '(min-width: 640px) min(848px, calc(100vw - 112px), 93.333vh), '
    'min(calc(100vw - 64px), 93.333vh)'
)


def output_path(key, width, fmt):
    if key.startswith('camera-'):
        directory = OUTPUT / 'cameras'
        stem = key
        if width != 928:
            directory /= str(width)
    else:
        directory = OUTPUT / 'gallery'
        stem = key.split('-')[0]
        if key.endswith('-card'):
            directory = directory / 'thumbnails' / str(width)
        elif width != 1600:
            directory /= str(width)
    return directory / f'{stem}.{fmt}'


def encode(image, key, width, fmt, quality):
    # Clear inherited EXIF/ICC/etc. after applying orientation; preserve RGBA.
    image.info.clear()
    buffer = BytesIO()
    options = {'quality': quality}
    if fmt == 'webp':
        options['method'] = 6
    else:
        options.update(speed=4, max_threads=2)
    image.save(buffer, format=fmt.upper(), **options)
    data = buffer.getvalue()
    path = output_path(key, width, fmt)
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists() or path.read_bytes() != data:
        path.write_bytes(data)
    return path.relative_to(PUBLIC).as_posix(), len(data)


def variants(image, key, widths, sizes, webp_quality, avif_quality, crop_center=None, fallback_width=None):
    sources = {'avif': [], 'webp': []}
    fallbacks = {}
    for width in widths:
        if crop_center is not None:
            resized = ImageOps.fit(
                image, (width, round(width * 4 / 3)), Image.Resampling.LANCZOS,
                centering=crop_center,
            )
        else:
            resized = image.resize(
                (width, round(image.height * width / image.width)),
                Image.Resampling.LANCZOS,
            )
        for fmt, quality in [('avif', avif_quality), ('webp', webp_quality)]:
            url, byte_count = encode(resized, key, width, fmt, quality)
            sources[fmt].append(f'{url} {width}w')
            if fmt == 'webp':
                fallbacks[width] = url
            print(f'{key:16} {width:4}px {fmt:4} {byte_count:7,} bytes', flush=True)
    if fallback_width is None:
        fallback_width = widths[1] if len(widths) > 2 else widths[0]
    return {
        'src': fallbacks[fallback_width],
        'avif': ', '.join(sources['avif']),
        'webp': ', '.join(sources['webp']),
        'sizes': sizes,
        'width': widths[-1],
        'height': resized.height,
    }


def update_img(tag, asset):
    attributes = {
        'src': asset['src'], 'srcset': asset['webp'], 'sizes': asset['sizes'],
        'width': asset['width'], 'height': asset['height'], 'decoding': 'async',
    }
    for name, value in attributes.items():
        tag = re.sub(rf'\s{name}="[^"]*"', '', tag)
        tag = tag[:-1] + f' {name}="{escape(str(value), quote=True)}">'
    return tag


def generate_logos():
    logos = {}
    for name in ['logo', 'logo-dark']:
        with Image.open(ORIGINALS / 'logos' / f'{name}.png') as source:
            image = ImageOps.exif_transpose(source).convert('RGBA')
        candidates = []
        for width in LOGO_WIDTHS:
            resized = image.resize(
                (width, round(image.height * width / image.width)),
                Image.Resampling.LANCZOS,
            )
            resized.info.clear()
            path = OUTPUT / 'logos' / str(width) / f'{name}.webp'
            path.parent.mkdir(parents=True, exist_ok=True)
            resized.save(path, format='WEBP', lossless=True, method=6)
            url = path.relative_to(PUBLIC).as_posix()
            candidates.append(f'{url} {width}w')
            print(f'{name:16} {width:4}px webp {path.stat().st_size:7,} bytes', flush=True)
        logos[name] = {
            'src': candidates[0].split()[0], 'webp': ', '.join(candidates),
            'width': image.width, 'height': image.height,
        }
        if name == 'logo':
            favicon = ImageOps.contain(image, (64, 64), Image.Resampling.LANCZOS)
            favicon.info.clear()
            favicon.save(PUBLIC / 'favicon.png', optimize=True)
    return logos


def update_frontend(assets, logos):
    images_path = PUBLIC / 'images.js'
    images = images_path.read_text()
    manifest = json.dumps(assets, indent=2)
    block = (
        '// BEGIN GENERATED IMAGE ASSETS (python3 scripts/optimize_images.py)\n'
        'export const IMAGE_ASSETS = ' + manifest + ';\n'
        '// END GENERATED IMAGE ASSETS'
    )
    images, count = re.subn(
        r'// BEGIN GENERATED IMAGE ASSETS[^\n]*\n.*?// END GENERATED IMAGE ASSETS',
        lambda _: block, images, flags=re.DOTALL,
    )
    if count != 1:
        raise ValueError('Expected exactly one generated image manifest in images.js')

    html_path = PUBLIC / 'index.html'
    html = html_path.read_text()

    def logo(match):
        tag = match.group()
        src = re.search(r'\bsrc="([^"]+)"', tag)
        if not src or Path(src[1]).stem not in logos:
            return tag
        asset = dict(logos[Path(src[1]).stem])
        # Include the header's 1.35 scale transform in its visual width.
        asset['sizes'] = '72px' if 'loading="lazy"' in tag else '135px'
        return update_img(tag, asset)

    html = re.sub(r'<img\b[^>]+>', logo, html)
    html = re.sub(
        r'(<link rel="icon" type="image/png" href=")[^"]+(">)',
        r'\g<1>favicon.png\2', html,
    )

    def picture(match):
        opening, key, contents, indent = match.groups()
        asset = assets[key]
        img = re.search(r'<img\b[^>]+>', contents).group()
        sources = ''.join(
            f'\n{indent}  <source type="image/{fmt}" '
            f'srcset="{asset[fmt]}" sizes="{asset["sizes"]}">'
            for fmt in ['avif', 'webp']
        )
        return (
            opening + sources + f'\n{indent}  ' + update_img(img, asset)
            + f'\n{indent}</picture>'
        )

    html, count = re.subn(
        r'(<picture data-image="([^"]+)"[^>]*>)(.*?)\n([ \t]*)</picture>',
        picture, html, flags=re.DOTALL,
    )
    if count != 5:
        raise ValueError(f'Expected five static image pictures, found {count}')
    # Write references only once every image has been encoded successfully.
    images_path.write_text(images)
    html_path.write_text(html)


def main():
    if not features.check('webp') or not features.check('avif'):
        raise SystemExit('Pillow needs WebP and AVIF support; install scripts/requirements-images.txt')
    OUTPUT.mkdir(parents=True, exist_ok=True)
    assets = {}
    for color in ['pink', 'white', 'brown', 'purple', 'black']:
        with Image.open(ORIGINALS / 'cameras' / f'camera-{color}.png') as source:
            image = ImageOps.exif_transpose(source).convert('RGBA')
        key = f'camera-{color}'
        assets[key] = variants(image, key, CAMERA_WIDTHS, CAMERA_SIZES, 85, 60, fallback_width=384)
    for number in range(1, 5):
        with Image.open(GALLERY_ORIGINALS / f'shot{number}.JPG') as source:
            image = ImageOps.exif_transpose(source).convert('RGB')
        key = f'shot{number}-card'
        # Leave room for the handbag on the left side of the first shot.
        crop_center = (0.36, 0.5) if number == 1 else (0.5, 0.5)
        assets[key] = variants(
            image, key, GALLERY_WIDTHS, GALLERY_SIZES, 78, 48,
            crop_center=crop_center, fallback_width=256,
        )
        key = f'shot{number}-lightbox'
        assets[key] = variants(image, key, [800, 1600], LIGHTBOX_SIZES, 85, 63)
    update_frontend(assets, generate_logos())


if __name__ == '__main__':
    main()
