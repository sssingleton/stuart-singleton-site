"""Print '<model>\t<taken_at UTC ISO>' from a JPEG's EXIF. Used when mdls has no metadata (network shares
aren't Spotlight-indexed). Camera clock = US Central, matching what mdls reports for local files."""
import struct,sys,datetime as dt
from zoneinfo import ZoneInfo
def read(path):
    d=open(path,'rb').read(200000); i=d.find(b'Exif\x00\x00')
    if i<0: return '',''
    t=d[i+6:]; e='<' if t[:2]==b'II' else '>'
    u16=lambda o:struct.unpack(e+'H',t[o:o+2])[0]; u32=lambda o:struct.unpack(e+'I',t[o:o+4])[0]
    res={}
    def s(off,cnt): return t[off:off+cnt].rstrip(b'\0').decode(errors='ignore').strip()
    def ifd(off,name):
        for k in range(u16(off)):
            p=off+2+k*12; tag,typ,cnt=u16(p),u16(p+2),u32(p+4); v=u32(p+8)
            if tag==0x8769: ifd(v,'x')
            elif name=='0' and tag==0x0110: res['m']=s(v,cnt) if cnt>4 else s(p+8,cnt)
            elif name=='x' and tag==0x9003: res['d']=s(v,cnt)
    ifd(u32(4),'0')
    taken=''
    if res.get('d'):
        local=dt.datetime.strptime(res['d'],'%Y:%m:%d %H:%M:%S').replace(tzinfo=ZoneInfo('America/Chicago'))
        taken=local.astimezone(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    return res.get('m',''),taken
m,t=read(sys.argv[1]); print(f'{m}\t{t}')
