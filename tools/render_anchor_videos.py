#!/usr/bin/env python3
"""Offline, deterministic Laplace sprite animation. No network or model services.

Run: python tools/render_anchor_videos.py
Dependencies: numpy, Pillow, OpenCV; local ffmpeg/ffprobe with libvpx-vp9.
Only the four anchor-hd PNGs supply artwork. Motion is evaluated on a closed
periodic trajectory with endpoint-inclusive sampling (frame 149 == frame 0).
The duplicated endpoint deliberately provides an exact, motionless loop join;
the encoded timeline is still precisely 150 frames / 30 fps = 5 seconds.
All coordinates and deformation amplitudes below use the original 896x1200 grid.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import tempfile

import cv2
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
WIDTH, HEIGHT, FPS, FRAMES = 672, 900, 30, 150
MODES = ('idle', 'speaking', 'happy', 'curious')
# Original six marks, with a protected margin against every nonrigid field.
LOGOS = ((455,60,515,114), (354,546,421,614), (279,640,316,682),
         (551,681,615,731), (449,787,484,826), (208,1020,244,1059))


def smooth(x):
    x = np.clip(x, 0, 1)
    return x*x*x*(x*(x*6-15)+10)


def pulse(u, center, width):
    """Compact periodic C2 pulse; eyelids close faster than they reopen."""
    d = (u-center+.5) % 1-.5
    half = np.where(d < 0, width*.42, width*.58)
    return 1-smooth(np.abs(d)/half)


def feather_box(box, margin=9):
    x0,y0,x1,y1 = box
    yy,xx = np.mgrid[:1200,:896].astype(np.float32)
    edge = np.minimum.reduce((xx-x0, x1-1-xx, yy-y0, y1-1-yy))
    return smooth(edge/margin).astype(np.float32)[...,None]


class Animator:
    def __init__(self, source):
        self.sprites = {}
        for name in ('base', 'blink', 'speak_mid', 'speak_open'):
            with Image.open(source/f'{name}.png') as im:
                if im.size != (896,1200) or im.mode != 'RGBA':
                    raise ValueError(f'{name}: expected 896x1200 RGBA')
                a = np.asarray(im, dtype=np.float32)/255
            # Premultiply before sampling to prevent black edge contamination.
            a[...,:3] *= a[...,3:4]
            self.sprites[name] = a
        base = self.sprites['base']
        for name, sprite in self.sprites.items():
            for x0,y0,x1,y1 in LOGOS:
                if not np.array_equal(sprite[y0:y1,x0:x1], base[y0:y1,x0:x1]):
                    raise ValueError(f'{name}: logo region differs from base')
        self.eye = feather_box((343,285,568,370), 8)
        self.mouth = feather_box((410,375,510,447), 9)
        self.sy,self.sx = np.mgrid[:1200,:896].astype(np.float32)
        oy,ox = np.mgrid[:HEIGHT,:WIDTH].astype(np.float32)
        self.x = (ox+.5)/.75-.5
        self.y = (oy+.5)/.75-.5
        # Masks are evaluated again in inverse-pose coordinates in render().
        self.cheeks = (self.gauss(self.sx,self.sy,387,369,19,11) +
                       self.gauss(self.sx,self.sy,528,371,19,11))[...,None]

    @staticmethod
    def gauss(x,y,cx,cy,rx,ry):
        return np.exp(-.5*(((x-cx)/rx)**2+((y-cy)/ry)**2))

    def controls(self, mode, u):
        p = 2*math.pi*u
        sn = math.sin
        blink = float(pulse(u,.26,.070))
        mid = opened = smile = 0.
        tilt = 1.2*sn(p)
        bounce = 0.
        lean = 1.
        if mode == 'speaking':
            # Slow phrase gating plus several smooth syllabic harmonics. Never
            # switch sprite indices; mid/open weights form a convex partition.
            phrase = .55+.45*(.5-.5*math.cos(2*p))
            syllable = (.5+.5*sn(7*p+.55*sn(2*p)))**1.25
            energy = phrase*(.12+.88*syllable)
            opened = float(smooth((energy-.35)/.65))*.92
            mid = float(smooth(energy/.42))*(1-opened)
            tilt = 2.2*sn(p)
            bounce = 1.3*sn(2*p)+.7*sn(7*p)
            blink = max(blink,float(pulse(u,.77,.052)))
        elif mode == 'happy':
            smile = .7+.3*(.5+.5*sn(p))
            opened = .22*(.5+.5*sn(3*p))
            mid = .72*(1-opened)
            tilt = 2.8*sn(p)
            bounce = 2.1*sn(3*p)+.8*sn(2*p)
            blink = max(blink,float(pulse(u,.69,.065)))
        elif mode == 'curious':
            # C2 rise, distinct held +4 degree pose, and unhurried return.
            hold = float(smooth((u-.08)/.20)*(1-smooth((u-.65)/.27)))
            tilt = 4*hold
            lean = 1+.025*hold
            mid = .26*hold*(.8+.2*sn(2*p))
            bounce = .6*sn(p)
            blink = float(pulse(u,.56,.047))
        else:
            blink = max(blink,.85*float(pulse(u,.73,.052)),
                        .65*float(pulse(u,.80,.048)))
        return p,blink,mid,opened,smile,tilt,bounce,lean

    def render(self, mode, u):
        p,blink,mid,opened,smile,tilt,bounce,lean = self.controls(mode,u)
        src = self.sprites['base'].copy()
        for key,w in (('speak_mid',mid),('speak_open',opened)):
            # Add differences from the same base, preserving convex weights.
            src += (self.sprites[key]-self.sprites['base'])*(self.mouth*w)
        src += (self.sprites['blink']-src)*(self.eye*blink)
        if smile:
            glow = self.cheeks*(.075*smile)*src[...,3:4]
            src[...,:3] = src[...,:3]*(1-glow)+np.array([1.,.38,.40])*glow
        # Breathing and lean are uniform similarities anchored at the bottom.
        scale = lean*(1+.0028*math.sin(p))
        lift = 1.7*math.sin(p)+bounce
        x = (self.x-448)/scale+448
        y = (self.y-1200+lift)/scale+1200
        # Rigid head rotation; blend the neck, below the jaw and above badges.
        neck = 1-smooth((y-443)/78)
        angle = np.deg2rad(tilt)*neck
        dx,dy = x-459,y-452
        hx = 459+np.cos(angle)*dx+np.sin(angle)*dy
        hy = 452-np.sin(angle)*dx+np.cos(angle)*dy
        # Protect marks with flat zero-displacement cores and C2 falloffs.
        protect = np.ones_like(hx)
        for x0,y0,x1,y1 in LOGOS:
            dist = np.maximum.reduce((x0-12-hx,hx-x1-12,y0-12-hy,hy-y1-12,
                                      np.zeros_like(hx)))
            protect *= smooth(dist/22)
        g = lambda cx,cy,rx,ry: self.gauss(hx,hy,cx,cy,rx,ry)
        face_guard = 1-g(457,345,96,106)
        hair_l = g(282,426,64,83)*face_guard
        hair_r = g(630,419,58,87)*face_guard
        hem_l,hem_r = g(222,1070,65,165),g(711,1080,52,155)
        ear_l,ear_r = g(359,433,12,23),g(551,438,12,24)
        wx = (2.6*math.sin(2*p+.3)*hair_l + 2.3*math.sin(2*p+1.5)*hair_r
              +1.5*math.sin(p+.8)*hem_l +1.4*math.sin(p+2)*hem_r
              +1.05*math.sin(3*p+.4)*ear_l+.9*math.sin(3*p+1.4)*ear_r)
        wy = (.65*math.sin(2*p)*hair_l-.65*math.sin(2*p+.8)*hair_r)
        if smile:
            # Gentle cheek lift and 6% eye-smile compression; no logo touched.
            cheeks = g(386,373,25,20)+g(528,373,25,20)
            eyes = g(402,327,30,14)+g(518,330,30,14)
            wy += 1.8*smile*cheeks + .06*smile*(hy-329)*eyes
        mx = (hx-wx*protect).astype(np.float32)
        my = (hy-wy*protect).astype(np.float32)
        rgba = cv2.remap(src,mx,my,cv2.INTER_CUBIC,borderMode=cv2.BORDER_CONSTANT)
        rgba = np.clip(rgba,0,1)
        alpha = rgba[...,3:4]
        rgba[...,:3] = np.minimum(rgba[...,:3],alpha)/np.maximum(alpha,1/65535)
        rgba[...,:3][alpha[...,0]<1/255] = 0
        return np.rint(rgba*255).astype(np.uint8)


def run_json(args):
    return json.loads(subprocess.check_output(args,text=True))


def verify(path):
    info = run_json(['ffprobe','-v','error','-count_frames','-show_streams',
                     '-show_format','-of','json',str(path)])
    s = info['streams'][0]
    assert (s['width'],s['height']) == (WIDTH,HEIGHT)
    assert s['codec_name'] == 'vp9' and s['r_frame_rate'] == '30/1'
    assert int(s['nb_read_frames']) == FRAMES
    assert abs(float(info['format']['duration'])-5) < .00001
    assert s.get('tags',{}).get('alpha_mode') == '1', 'missing WebM alpha flag'
    # Native ffprobe VP9 commonly reports yuv420p even with AlphaMode=1.
    # Force libvpx to prove that the actual decoded frame has yuva420p planes.
    decoded = run_json(['ffprobe','-v','error','-c:v','libvpx-vp9',
                        '-read_intervals','%+#1','-show_frames','-of','json',str(path)])
    assert decoded['frames'][0]['pix_fmt'] == 'yuva420p'
    raw = subprocess.check_output(['ffmpeg','-v','error','-c:v','libvpx-vp9','-i',str(path),
                                   '-frames:v','1','-vf','alphaextract','-f','rawvideo',
                                   '-pix_fmt','gray','-'])
    a = np.frombuffer(raw,np.uint8)
    assert a.size == WIDTH*HEIGHT and a.min() == 0 and a.max() == 255
    # Check the decoded seam as well as exact source endpoint identity. Lossy
    # VP9 can reconstruct equal inputs a few pixel levels differently.
    seam_raw = subprocess.check_output([
        'ffmpeg','-v','error','-c:v','libvpx-vp9','-i',str(path),
        '-vf',"select='eq(n,0)+eq(n,1)+eq(n,148)+eq(n,149)'",
        '-fps_mode','passthrough','-pix_fmt','rgba','-f','rawvideo','-'])
    seam_frames = np.frombuffer(seam_raw,np.uint8).reshape(4,HEIGHT,WIDTH,4).astype(np.float32)
    seam_mae = float(np.abs(seam_frames[3]-seam_frames[0]).mean())
    step_mae = float((np.abs(seam_frames[1]-seam_frames[0]).mean()+
                      np.abs(seam_frames[3]-seam_frames[2]).mean())/2)
    assert seam_mae < .15 and seam_mae <= max(.02,step_mae*1.5), 'visible decoded seam'
    assert path.stat().st_size < 1_200_000, 'clip exceeds size budget' 
    return dict(file=path.name,bytes=path.stat().st_size,frames=FRAMES,fps=FPS,
                duration=5.0,width=WIDTH,height=HEIGHT,decoded_pix_fmt='yuva420p',
                alpha_min=int(a.min()),alpha_max=int(a.max()),
                decoded_seam_mae_255=round(seam_mae,6),
                adjacent_frame_mae_255=round(step_mae,6),
                sha256=hashlib.sha256(path.read_bytes()).hexdigest())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'assets/anchor-video')
    parser.add_argument('--modes',nargs='+',choices=MODES,default=list(MODES))
    args = parser.parse_args()
    cv2.setNumThreads(1)
    args.output.mkdir(parents=True,exist_ok=True)
    animator = Animator(ROOT/'assets/anchor-hd')
    results = []
    for mode in args.modes:
        first = animator.render(mode,0.)
        assert np.array_equal(first,animator.render(mode,1.)), 'trajectory is not closed'
        # Replace destination only after encoding and verification both succeed.
        with tempfile.TemporaryDirectory(prefix='anchor-render-',dir=args.output) as tmp:
            target = Path(tmp)/f'{mode}.webm'
            command = ['ffmpeg','-hide_banner','-loglevel','error','-y','-f','rawvideo',
                       '-pix_fmt','rgba','-s',f'{WIDTH}x{HEIGHT}','-r',str(FPS),'-i','-',
                       '-c:v','libvpx-vp9','-pix_fmt','yuva420p','-auto-alt-ref','0',
                       '-crf','28','-b:v','850k','-deadline','good','-cpu-used','4',
                       '-threads','4','-row-mt','1','-g',str(FRAMES),'-an',str(target)]
            proc = subprocess.Popen(command,stdin=subprocess.PIPE)
            samples = []
            try:
                for i in range(FRAMES):
                    # Exact endpoint reuse also eliminates floating-point drift.
                    frame = first if i in (0,FRAMES-1) else animator.render(mode,i/(FRAMES-1))
                    proc.stdin.write(frame.tobytes())
                    if i in (0,38,75,112):
                        samples.append(Image.fromarray(frame))
                    if i % 50 == 0:
                        print(f'{mode}: {i}/{FRAMES}',flush=True)
                proc.stdin.close()
                if proc.wait() != 0:
                    raise RuntimeError('ffmpeg encoding failed')
            finally:
                if proc.poll() is None:
                    proc.kill(); proc.wait()
            result = verify(target)
            target.replace(args.output/f'{mode}.webm')
            result['source_endpoint_max_difference'] = 0
            results.append(result)
            # Local contact sheet makes expressions and silhouette reviewable.
            sheet = Image.new('RGB',(WIDTH*4,HEIGHT),(36,45,57))
            for j,im in enumerate(samples):
                sheet.paste(im,(j*WIDTH,0),im)
            sheet.thumbnail((1344,450))
            ImageDraw.Draw(sheet).text((8,8),mode,fill='white')
            sheet.save(args.output/f'{mode}-preview.jpg',quality=92)
            print(json.dumps(result),flush=True)
    manifest = dict(renderer='tools/render_anchor_videos.py',
                    endpoint_policy='150 endpoint-inclusive samples, exact repeated endpoint',
                    inputs={p.name:hashlib.sha256(p.read_bytes()).hexdigest()
                            for p in sorted((ROOT/'assets/anchor-hd').glob('*.png'))
                            if p.stem in ('base','blink','speak_mid','speak_open')},clips=results)
    (args.output/'verification.json').write_text(json.dumps(manifest,indent=2)+'\n')


if __name__ == '__main__':
    main()
