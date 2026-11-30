# Builds /og-client-gallery.jpg, the share card for private client galleries (/g/<code>).
# Reuses the photo half of og-gallery.jpg so no client photo ever appears in a preview.
#   cd _og_build && python3 render_client_gallery.py
from PIL import Image, ImageDraw, ImageFont
import os
here = os.path.dirname(os.path.abspath(__file__))
base = Image.open(os.path.join(here, '..', 'og-gallery.jpg')).convert('RGB')
W, H = base.size
bg = base.getpixel((20, 20))
img = base.copy()
d = ImageDraw.Draw(img)
d.rectangle([0, 0, 559, H], fill=bg)
mono = ImageFont.truetype(os.path.join(here, 'fonts', 'ShareTechMono.ttf'), 20)
mono_s = ImageFont.truetype(os.path.join(here, 'fonts', 'ShareTechMono.ttf'), 16)
bebas = ImageFont.truetype(os.path.join(here, 'fonts', 'BebasNeue.ttf'), 106)
body = ImageFont.truetype('/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', 24)
def spaced(x, y, s, f, fill, gap):
    for ch in s:
        d.text((x, y), ch, font=f, fill=fill); x += d.textlength(ch, font=f) + gap
d.line([72, 86, 142, 86], fill=(90, 90, 90), width=2)
spaced(72, 104, 'PRIVATE CLIENT GALLERY', mono, (150, 150, 150), 5)
d.text((72, 178), 'YOUR PHOTOS', font=bebas, fill=(244, 241, 234))
d.text((72, 282), 'ARE READY', font=bebas, fill=(244, 241, 234))
d.line([72, 418, 372, 418], fill=(60, 60, 60), width=1)
d.text((72, 440), 'View, favorite and download your', font=body, fill=(190, 190, 190))
d.text((72, 474), 'gallery from Stuart Singleton.', font=body, fill=(190, 190, 190))
spaced(72, 568, 'STUARTSINGLETON.COM', mono_s, (110, 110, 110), 5)
img.save(os.path.join(here, '..', 'og-client-gallery.jpg'), 'JPEG', quality=90, optimize=True, progressive=True)
print('ok', img.size)
