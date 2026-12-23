"""Makes the small WebP copies the site serves (needs: pip install pillow).

Run after adding or replacing a picture in assets/:
    python3 scripts/optimize-images.py

Writes assets/opt/<name>-<width>.webp and assets/opt/manifest.json. Pictures
that are not in the manifest still work: the site then serves the original.
"""
import glob
import hashlib
import json
import os
from PIL import Image

os.chdir(os.path.join(os.path.dirname(__file__), '..'))
OUT = 'assets/opt'
WIDTHS = [480, 800, 1280, 1600, 1920]
# Logos and icons are shown small, so they get their own sizes.
SMALL = {'dds-logo-transparent.png': [96, 192, 390], 'whatsapp-logo.png': [144], 'linkedin-logo.png': [144]}
SKIP = {'dds-logo-latest.jpeg', 'captain-dinesh.jpg'}

os.makedirs(OUT, exist_ok=True)
manifest = {}
for path in sorted(glob.glob('assets/*.jpg') + glob.glob('assets/*.png')):
    name = os.path.basename(path)
    if name in SKIP or '-share.' in name:
        continue
    im = Image.open(path)
    im = im.convert('RGBA' if im.mode == 'RGBA' and im.getextrema()[3][0] < 255 else 'RGB')
    w, h = im.size
    widths = SMALL.get(name) or [x for x in WIDTHS if x < w] + [w]
    variants = []
    for x in widths:
        out = f'{OUT}/{os.path.splitext(name)[0]}-{x}.webp'
        im.resize((x, round(h * x / w)), Image.LANCZOS).save(out, quality=82, method=6)
        with open(out, 'rb') as f:
            v = hashlib.md5(f.read()).hexdigest()[:8]
        variants.append({'w': x, 'src': f'/{out}?v={v}'})
    manifest['/' + path] = {'width': w, 'height': h, 'variants': variants}

with open(f'{OUT}/manifest.json', 'w') as f:
    json.dump(manifest, f, indent=1)
    f.write('\n')
