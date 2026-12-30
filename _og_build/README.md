# Motion share card generator

Builds the animated homepage share card (`/og-home-v2.gif`, `.mp4`, `.jpg`) by
recreating the landing-page terminal boot at 1200x630.

```
cd _og_build
python3 render.py                       # -> frames/ + poster.png
ffmpeg -y -framerate 15 -i frames/f%03d.png \
  -c:v libx264 -pix_fmt yuv420p -crf 20 -preset slow -movflags +faststart \
  ../og-home-v2.mp4
ffmpeg -y -framerate 15 -i frames/f%03d.png \
  -vf "fps=12,split[a][b];[a]palettegen=max_colors=48:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  -loop 0 ../og-home-v2.gif
python3 -c "from PIL import Image; Image.open('poster.png').convert('RGB').save('../og-home-v2.jpg','JPEG',quality=90,optimize=True,progressive=True)"
```

Two things that are load-bearing, do not "simplify" them away:

1. **Frame 0 is the FINISHED card, not an empty terminal.** LinkedIn, Facebook,
   X and Google only ever read one frame. The loop is therefore: finished card
   (1.3s hold) -> reboot -> rebuild -> finished card.
2. **Ship under a NEW filename when the design changes** (`-v3`, etc.) and update
   the tags in `index.html` + `og/whoami.html`. Unfurl caches key on URL; reusing
   a filename means iMessage and Slack keep serving the old card for weeks.

Fonts are vendored (Share Tech Mono, Bebas Neue — the real site faces, SIL OFL).

## /fonts share card (`/og-fonts-v2.gif`, `.mp4`, `.jpg`)

Same pipeline, in the /fonts page look: charcoal paper, a stack of light grey
specimen cards, one grain on top. The front card flips through 12 library faces
(read from `labs/type-library/library-data.js` and `library-more.js`). Frame 0 is the
finished card on SSS Display Cut.

```
cd _og_build
python3 render_fonts.py                 # -> frames_fonts/ + poster_fonts.png
ffmpeg -y -framerate 15 -i frames_fonts/f%03d.png \
  -c:v libx264 -pix_fmt yuv420p -crf 20 -preset slow -movflags +faststart ../og-fonts-v2.mp4
ffmpeg -y -framerate 15 -i frames_fonts/f%03d.png \
  -vf "fps=12,split[a][b];[a]palettegen=max_colors=48:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
  -loop 0 ../og-fonts-v2.gif
python3 -c "from PIL import Image; Image.open('poster_fonts.png').convert('RGB').save('../og-fonts-v2.jpg',quality=90)"
```

Keep `labs/type-library/index.html` under 1 MB: Apple's Messages preview stops
at 1 MB for the page itself, which is why the font data lives in
`library-data.js`. Extra fonts vendored here: DM Sans and SSS Display Cut (TTF
of `/type/sss-display/SSSDisplay-Cut.woff2`), both used on the page.

## /photos/web share card (`/og-photo-web-v3.jpg`, `.mp4`)

The page itself with Stuart's name in the middle: a still, and a loop of the photos arriving that starts and ends on
the finished wall. Messages plays the MP4; most other apps show the still. `python3 -m http.server 8123` works as the
local server.

```
node _og_build/render_photo_web.cjs http://localhost:8123/labs/photo-web/index.html og-photo-web-v3 -1 1
python3 -c "from PIL import Image; Image.open('og-photo-web-v3.png').convert('RGB').save('og-photo-web-v3.jpg',quality=88)"
rm og-photo-web-v3.png
```
