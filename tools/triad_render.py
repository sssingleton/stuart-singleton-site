# Apply the Triad grade (same model as swatches.py) on top of each Sun Pack example image. Medium strength.
import csv, colorsys, json, os, shutil, sys
import numpy as np
from PIL import Image
CSV='/Volumes/Photography/06_Presets_and_LUTs/Editing/heliograph-sun-pack/grade-values.csv'
ex=sys.argv[1]; K=float(os.environ.get('K','0.35')); strength=sys.argv[2] if len(sys.argv)>2 else '2 Medium'
rows=[r for r in csv.DictReader(open(CSV)) if r['style']=='Triad' and r['strength']==strength]
by={r['time'][:2]:r for r in rows}
m=json.load(open(f'{ex}/manifest.json'))
def lin(a): return np.where(a<=0.04045,a/12.92,((a+0.055)/1.055)**2.4)
def enc(a): a=np.clip(a,0,1); return np.where(a<=0.0031308,a*12.92,1.055*a**(1/2.4)-0.055)
out=f'{ex}/triad'
for ph in m['photos']:
    d=ph['dir']; os.makedirs(f'{out}/{d}',exist_ok=True)
    shutil.copy(f'{ex}/{d}/before.jpg',f'{out}/{d}/before.jpg')
    for k,r in by.items():
        im=Image.open(f'{ex}/{d}/{k}.jpg'); icc=im.info.get('icc_profile')
        rgb=np.asarray(im.convert('RGB'),dtype=np.float32)/255  # gamma-encoded, closer to how LR's wheels read
        L=(0.2126*rgb[...,0]+0.7152*rgb[...,1]+0.0722*rgb[...,2])[...,None]; Y0=L.copy()
        for hk,sk,w in (('sh_hue','sh_sat',(1-L)**2),('mid_hue','mid_sat',1-np.abs(2*L-1)),('hl_hue','hl_sat',L**2)):
            c=np.array(colorsys.hsv_to_rgb(int(r[hk])/360,1,1),dtype=np.float32)-0.5
            rgb=rgb+(int(r[sk])/100)*K*w*c
        Y1=(0.2126*rgb[...,0]+0.7152*rgb[...,1]+0.0722*rgb[...,2])[...,None]; rgb=rgb+(Y0-Y1)  # keep brightness
        o=Image.fromarray((np.clip(rgb,0,1)*255+0.5).astype(np.uint8))
        o.save(f'{out}/{d}/{k}.jpg',quality=82,optimize=True,progressive=True,**({'icc_profile':icc} if icc else {}))
    print(d,'ok')
tm=dict(m); tm['base']='/labs/heliograph/examples/triad/'
tm['presets']=[{'id':'before','label':'Before'}]+[{'id':k,'label':f"{by[k]['time']} · Medium"} for k in sorted(by)]
json.dump(tm,open(f'{out}/manifest.json','w'),indent=2)
