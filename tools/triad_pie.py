# Pie cover: one photo, 11 wedges from the centre, each wedge a different preset.
import sys, math
import numpy as np
from PIL import Image, ImageDraw, ImageFont
d, out = sys.argv[1], sys.argv[2]; W,H = 1200,1500
def fit(p):
    im=Image.open(p).convert('RGB'); import os
    b=float(os.environ.get('KEEP_TOP','1'))  # keep only the top part (drops signage near the bottom)
    im=im.crop((0,0,im.width,round(im.height*b))); s=max(W/im.width,H/im.height)
    im=im.resize((round(im.width*s),round(im.height*s)),Image.LANCZOS); l=(im.width-W)//2; t=(im.height-H)//2
    return np.asarray(im.crop((l,t,l+W,t+H)))
ims=[fit(f'{d}/{k:02d}.jpg') for k in range(1,12)]
yy,xx=np.mgrid[0:H,0:W]; cx,cy=W/2,H/2
ang=(np.degrees(np.arctan2(xx-cx,-(yy-cy)))+360)%360   # 0 = straight up, clockwise
idx=np.minimum((ang/(360/11)).astype(int),10)
outa=np.zeros((H,W,3),np.uint8)
for k in range(11): outa[idx==k]=ims[k][idx==k]
img=Image.fromarray(outa); dr=ImageDraw.Draw(img)
R=math.hypot(W,H)
for k in range(11):
    a=math.radians(k*360/11); dr.line([(cx,cy),(cx+R*math.sin(a),cy-R*math.cos(a))],fill=(246,245,242),width=3)
try: f=ImageFont.truetype('/Library/Fonts/ShareTechMono-Regular.ttf',30)
except Exception:
    f=ImageFont.truetype('/System/Library/Fonts/Menlo.ttc',28)
for k in range(11):
    a=math.radians((k+0.5)*360/11); r=min(W,H)*0.36
    x,y=cx+r*math.sin(a),cy-r*math.cos(a); t=f'{k+1:02d}'
    b=dr.textbbox((0,0),t,font=f); w,h=b[2]-b[0],b[3]-b[1]
    dr.rectangle([x-w/2-8,y-h/2-8,x+w/2+8,y+h/2+10],fill=(26,26,26)); dr.text((x-w/2,y-h/2-b[1]),t,fill=(246,245,242),font=f)
img.save(out,quality=86,optimize=True,progressive=True)
