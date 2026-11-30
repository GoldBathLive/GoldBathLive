"""Deterministic six-region patch; keep a pristine source for repeatable execution."""
from pathlib import Path
import subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
ROOT = Path(__file__).resolve().parents[1]
DIR = ROOT / 'assets/anchor-hd'
BACKUP = DIR / '.original-base.png'
if not BACKUP.exists():
    BACKUP.write_bytes((DIR / 'base.png').read_bytes())
base = Image.open(BACKUP).convert('RGBA')
# Each polygon follows the old ink, staying inside the original badge border.
regions = [
 ('Beret', (455,60,515,114), [(459,83),(475,63),(497,63),(512,85),(512,95),(489,111),(475,109),(458,97)], (485,87),42,0,(251,237,221)),
 ('Microphone', (354,546,421,614), [(368,551),(395,552),(412,569),(407,592),(402,608),(365,597),(360,582)], (387,575),38,-17,(224,128,143)),
 ('Collar', (279,640,316,682), [(284,650),(303,642),(312,652),(305,679),(282,677)], (298,662),25,18,(244,226,205)),
 ('Cue card', (551,681,615,731), [(558,697),(578,683),(598,682),(613,699),(610,716),(604,729),(560,730),(551,715)], (583,707),43,8,(242,216,203)),
 ('PRESS', (449,787,484,826), [(450,790),(480,790),(483,824),(450,824)], (466,806),27,0,(247,215,207)),
 ('Bag', (208,1020,244,1059), [(216,1022),(239,1024),(242,1046),(230,1057),(209,1050)], (226,1040),27,-15,(246,227,207)),
]
subprocess.run(['magick','-background','none','-density','3072',str(ROOT/'assets/models/minimax-color.svg'),'-resize','512x512','/tmp/minimax-color.png'],check=True)
subprocess.run(['magick','-background','none','-density','3072',str(ROOT/'assets/models/minimax.svg'),'-resize','512x512','-channel','RGB','-fill','#fff8ee','-colorize','100','/tmp/minimax-white.png'],check=True)
for name, box, polygon, center, size, angle, color in regions:
    # Reconstruct each badge's original light/shadow plane from clean paper samples.
    samples = {
      'Beret': [(456,62),(513,62),(513,110),(457,100)],
      'Microphone': [(363,552),(409,566),(364,586),(401,610)],
      'Collar': [(279,650),(303,640),(279,678)],
      'Cue card': [(551,681),(613,681),(551,729),(613,729)],
      'PRESS': [(450,788),(447,808),(450,825),(482,825)],
      'Bag': [(217,1020),(241,1028),(210,1051)],
    }[name]
    matrix=np.array([[x,y,1] for x,y in samples],dtype=float)
    colors=np.array([base.getpixel(p)[:3] for p in samples],dtype=float)
    coeff=np.linalg.lstsq(matrix,colors,rcond=None)[0]
    mask = Image.new('L',base.size); ImageDraw.Draw(mask).polygon(polygon,fill=255)
    mask=mask.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(1.3))
    fill=base.copy(); pix=fill.load()
    for y in range(box[1],box[3]):
        for x in range(box[0],box[2]):
            rgb=np.array([x,y,1])@coeff
            pix[x,y]=tuple(int(round(v)) for v in np.clip(rgb,0,255))+(255,)
    # Restrict all changes (including antialiasing) to the documented sync rectangle.
    region=Image.new('L',base.size); ImageDraw.Draw(region).rectangle((box[0],box[1],box[2]-1,box[3]-1),fill=255)
    from PIL import ImageChops
    mask=ImageChops.multiply(mask,region)
    base.paste(fill,(0,0),mask)
    logo = Image.open('/tmp/minimax-white.png' if name=='Microphone' else '/tmp/minimax-color.png').convert('RGBA')
    logo = logo.resize((size,size),Image.Resampling.LANCZOS).rotate(angle,Image.Resampling.BICUBIC,expand=True)
    logo.putalpha(logo.getchannel('A').point(lambda a: round(a*.9)))
    base.alpha_composite(logo,(center[0]-logo.width//2,center[1]-logo.height//2))
for name in ('base','blink','speak_mid','speak_open'):
    original=Image.open(DIR/f'{name}.png').convert('RGBA')
    frame=base.copy()
    # Existing renderer only samples these exact rectangles. Keep its expression pixels
    # unchanged and normalize independently generated body pixels to the common base.
    expression={'blink':(343,285,568,370), 'speak_mid':(410,375,510,447), 'speak_open':(410,375,510,447)}.get(name)
    if expression: frame.paste(original.crop(expression), expression[:2])
    for _,box,*_ in regions:
        frame.paste(base.crop(box),box[:2])
    frame.save(DIR/f'{name}.png')
canvas=Image.new('RGB',(900,600),'#f8eedf'); d=ImageDraw.Draw(canvas)
for i,(name,box,*_) in enumerate(regions):
    x=(i%3)*300; y=(i//3)*300
    pad=(box[0]-12,box[1]-12,box[2]+12,box[3]+12)
    crop=base.crop(pad); crop.thumbnail((260,250)); crop=crop.resize((int(crop.width*min(260/crop.width,250/crop.height)),int(crop.height*min(260/crop.width,250/crop.height))))
    canvas.paste(crop,(x+20,y+35),crop); d.text((x+20,y+12),name,fill='#302821')
canvas.save('/tmp/minimax_logo_verify.png')
for name in ('base','blink','speak_mid','speak_open'):
    frame=Image.open(DIR/f'{name}.png'); assert frame.size==(896,1200) and frame.mode=='RGBA'
    for _,box,*_ in regions: assert frame.crop(box).tobytes()==base.crop(box).tobytes()
print('Four aligned RGBA frames verified; /tmp/minimax_logo_verify.png')

for name,box in [('blink',(343,285,568,370)),('speak_mid',(410,375,510,447)),('speak_open',(410,375,510,447))]:
    frame=Image.open(DIR/f'{name}.png').convert('RGBA')
    frame.paste(base.crop(box),box[:2])
    assert frame.tobytes()==base.tobytes(), name
print('Body pixels now identical outside the existing expression sampling rectangles')
