#!/usr/bin/env python3
# Image work for the training-data bank (lib/trainingBank.js). Reads one job as JSON on stdin,
# answers JSON on stdout. Run with python3 -I: numpy and Pillow from the system (Debian packages);
# tifffile is used only when it is installed system-wide, for TIFFs Pillow cannot read or write.
#
# mode "ingest": {raw, rawType, marked?, markedType?, blank: [{x,y,w,h}], label, outDir}
#   Decodes the raw image, blanks the declared areas (burned-in text), and writes it again with
#   no metadata at all: raw.png (8/16-bit grey or RGB/RGBA), raw.tif (any other pixel type,
#   deflate, baseline tags only) or raw.jpg (a JPEG source: re-encoded at quality 95 only when
#   something is blanked, else its pixels are copied without any APP/COM segment). A PNG source with
#   nothing blanked, 8-bit grey/RGB/RGBA or 16-bit grey, is copied the same way: only its IHDR, PLTE,
#   tRNS, IDAT and IEND chunks (CRCs checked), no metadata chunk, the pixel data byte for byte, so
#   it is not compressed again (that took seconds for large images). Written PNGs use zlib level 1.
#   marked.jpg: the source's marked image (blanked at the same places, scaled to its size), or,
#   without one, drawn here from the label. Answers {raw: {file, type, width, height, channels,
#   dtype, bitDepth}, marked: {file, width, height}}.
#   With frame: [r, g, b] (cryoEM pictures from before cryoEM 0.1.174, whose own marked image was
#   clipped), marked.jpg is drawn from the raw image by framed() instead, and the source's is not used.
# mode "remark": {items: [{raw, rawType, frame: [r, g, b], out}]} -> writes framed(raw) to each out;
#   answers {items: [{ok, width, height} | {ok: false, error}]}.
# mode "preview": {file, max} -> an 8-bit PNG (contrast-stretched, at most max px) as base64.
import io
import json
import os
import struct
import sys
import zlib

import numpy as np
from PIL import Image, ImageDraw
try:
    import tifffile
except ImportError:  # optional
    tifffile = None

Image.MAX_IMAGE_PIXELS = 400_000_000


class Fail(Exception):
    pass


def fail(msg):
    raise Fail(msg)


MRC_MODES = {0: np.int8, 1: np.int16, 2: np.float32, 6: np.uint16, 12: np.float16}


def read_mrc(path):
    """One MRC image (nz 1), rows as stored (row 0 first). The labels and any extended header are not read."""
    with open(path, 'rb') as f:
        h = f.read(1024)
        if len(h) < 1024 or h[208:211] != b'MAP':
            fail('the MRC file is not valid')
        order = '>' if h[212] == 0x11 else '<'
        nx, ny, nz, mode = np.frombuffer(h[0:16], dtype=f'{order}i4')
        nsymbt = int(np.frombuffer(h[92:96], dtype=f'{order}i4')[0])
        if nz != 1:
            fail(f'the MRC file holds {nz} sections; send one image per example')
        if int(mode) not in MRC_MODES or nx < 1 or ny < 1 or nsymbt < 0:
            fail(f'MRC mode {int(mode)} is not taken (only 0, 1, 2, 6 and 12)')
        f.seek(1024 + nsymbt)
        dt = np.dtype(MRC_MODES[int(mode)]).newbyteorder(order)
        a = np.fromfile(f, dtype=dt, count=int(nx) * int(ny))
        if a.size != int(nx) * int(ny):
            fail('the MRC file is shorter than its header says')
        a = a.reshape(int(ny), int(nx)).astype(dt.newbyteorder('='))
        return a.astype(np.float32) if a.dtype == np.float16 else a.astype(np.int16) if a.dtype == np.int8 else a


def read(path, kind):
    if kind == 'application/x-mrc':
        return read_mrc(path)
    if kind == 'image/tiff':
        try:
            im = Image.open(path)
            if getattr(im, 'n_frames', 1) != 1:
                fail(f'the TIFF has {im.n_frames} pages; send one image per example')
            im.load()
            if im.mode in ('F', 'I', 'I;16', 'I;16B', 'I;16S', 'L', 'RGB', 'RGBA'):
                a = np.asarray(im)
                return a.astype(np.uint16) if im.mode in ('I;16', 'I;16B') else a
            return np.asarray(im.convert('RGBA' if 'A' in im.mode else 'RGB'))
        except Fail:
            raise
        except Exception:  # noqa: BLE001 - try tifffile when it is there
            if tifffile is None:
                fail('this TIFF cannot be read here (Pillow cannot read it and tifffile is not installed)')
            with tifffile.TiffFile(path) as t:
                if len(t.pages) != 1:
                    fail(f'the TIFF has {len(t.pages)} pages; send one image per example')
                a = t.pages[0].asarray()
            if a.ndim == 3 and a.shape[0] in (3, 4) and a.shape[2] not in (3, 4):
                a = np.moveaxis(a, 0, -1)
            return a
    im = Image.open(path)
    im.load()
    if kind == 'image/png' and im.mode in ('I;16', 'I;16B', 'I'):
        return np.asarray(im).astype(np.uint16) if im.mode != 'I' else np.asarray(im)
    if im.mode not in ('L', 'RGB', 'RGBA'):
        im = im.convert('RGBA' if 'A' in im.mode else 'RGB')
    return np.asarray(im)


def blank(a, areas, sx=1.0, sy=1.0):
    if not areas:
        return a
    a = np.array(a, copy=True)
    h, w = a.shape[:2]
    fill = a.min()
    for r in areas:
        x0 = max(0, int(np.floor(r['x'] * sx)))
        y0 = max(0, int(np.floor(r['y'] * sy)))
        x1 = min(w, int(np.ceil((r['x'] + r['w']) * sx)))
        y1 = min(h, int(np.ceil((r['y'] + r['h']) * sy)))
        if x1 > x0 and y1 > y0:
            a[y0:y1, x0:x1, ...] = fill
    return a


def to8(a):
    """8-bit view for people: 0.5-99.5 % contrast stretch of grey or colour."""
    if a.dtype == np.uint8:
        return a
    f = a.astype(np.float32)
    step = max(1, int(np.sqrt(f.shape[0] * f.shape[1] / 1_000_000)))  # the percentiles from at most ~1 M pixels
    sample = f[::step, ::step]
    lo, hi = np.nanpercentile(sample, 0.5), np.nanpercentile(sample, 99.5)
    if not np.isfinite(lo) or not np.isfinite(hi) or hi <= lo:
        lo, hi = np.nanmin(f), np.nanmax(f)
    if hi <= lo:
        hi = lo + 1
    return (np.clip((np.nan_to_num(f, nan=lo) - lo) / (hi - lo), 0, 1) * 255).astype(np.uint8)


def pil8(a):
    b = to8(a)
    if b.ndim == 2:
        return Image.fromarray(b, 'L').convert('RGB')
    if b.shape[2] == 4:
        return Image.fromarray(b, 'RGBA').convert('RGB')
    return Image.fromarray(b[..., :3], 'RGB')


def framed(a, colour):
    """cryoEM 0.1.174's marked picture, to the pixel: grey = the raw stretched between its 0.5 and 99.5
    percentiles (over the finite pixels, linear interpolation; min and max when 99.5 is not above 0.5;
    non-finite pixels black), rounded and clamped; doubled (nearest) when 160 px wide or less; then a
    frame of 6 px per scale step OUTSIDE the picture, in the label's colour."""
    if a.ndim == 3:
        a = a[..., 0] if a.shape[2] == 1 else None
    if a is None:
        fail('a framed picture needs a grey raw image')
    f = a.astype(np.float64)
    ok = np.isfinite(f)
    g = np.zeros(f.shape, dtype=np.uint8)
    if ok.any():
        v = f[ok]
        lo, hi = np.percentile(v, 0.5), np.percentile(v, 99.5)
        if not hi > lo:
            lo, hi = v.min(), v.max()
        if hi > lo:
            g = np.clip(np.rint((np.where(ok, f, lo) - lo) / (hi - lo) * 255), 0, 255).astype(np.uint8)
        g[~ok] = 0
    s = 2 if g.shape[1] <= 160 else 1
    if s > 1:
        g = np.repeat(np.repeat(g, s, axis=0), s, axis=1)
    b = 6 * s
    out = np.empty((g.shape[0] + 2 * b, g.shape[1] + 2 * b, 3), dtype=np.uint8)
    out[...] = np.array(colour, dtype=np.uint8)
    out[b:b + g.shape[0], b:b + g.shape[1], :] = g[..., None]
    return Image.fromarray(out, 'RGB')


def save_framed(im, dst):
    im.save(dst, 'JPEG', quality=90, subsampling=0)


def remark(job):
    res = []
    for it in job.get('items') or []:
        try:
            a = read(it['raw'], it['rawType'])
            im = framed(a, it['frame'])
            save_framed(im, it['out'])
            res.append({'ok': True, 'width': im.size[0], 'height': im.size[1]})
        except Fail as e:  # one item fails, not the batch
            res.append({'ok': False, 'error': str(e)})
        except Exception as e:  # noqa: BLE001
            res.append({'ok': False, 'error': type(e).__name__})
    return {'items': res}


def strip_jpeg(src, dst):
    """Copy a JPEG without APPn (except JFIF APP0 and Adobe APP14) and COM segments."""
    d = open(src, 'rb').read()
    if d[:2] != b'\xff\xd8':
        fail('the JPEG is not valid')
    out = bytearray(b'\xff\xd8')
    i = 2
    while i < len(d):
        if d[i] != 0xFF:
            fail('the JPEG is not valid')
        m = d[i + 1]
        if m == 0xDA:  # start of scan: the rest is image data
            out += d[i:]
            break
        n = int.from_bytes(d[i + 2:i + 4], 'big')
        seg = d[i:i + 2 + n]
        if m == 0xE0:
            keep = seg[4:9] == b'JFIF\x00'
        elif 0xE1 <= m <= 0xEF:
            keep = m == 0xEE
        else:
            keep = m != 0xFE
        if keep:
            out += seg
        i += 2 + n
    open(dst, 'wb').write(bytes(out))


PNG_SIG = b'\x89PNG\r\n\x1a\n'
PNG_KEEP = (b'IHDR', b'PLTE', b'tRNS', b'IDAT', b'IEND')


def png_header(path):
    """(bit depth, colour type) from the IHDR, or None when the file is not a plain PNG."""
    with open(path, 'rb') as f:
        h = f.read(33)
    if len(h) < 33 or h[:8] != PNG_SIG or h[12:16] != b'IHDR':
        return None
    return h[24], h[25]


def strip_png(src, dst):
    """Copy a PNG with only its image chunks (IHDR, PLTE, tRNS, IDAT, IEND): every text, time, EXIF, colour
    profile or other ancillary chunk is left out. The pixel data is not decoded or compressed again."""
    d = open(src, 'rb').read()
    if d[:8] != PNG_SIG:
        fail('the PNG is not valid')
    out = bytearray(PNG_SIG)
    i = 8
    while i + 12 <= len(d):
        n = struct.unpack('>I', d[i:i + 4])[0]
        kind = d[i + 4:i + 8]
        end = i + 12 + n
        if end > len(d):
            fail('the PNG is shorter than its chunks say')
        if kind in PNG_KEEP:
            if zlib.crc32(d[i + 4:i + 8 + n]) & 0xFFFFFFFF != struct.unpack('>I', d[i + 8 + n:end])[0]:
                fail('the PNG is damaged (a chunk checksum is wrong)')
            out += d[i:end]
        i = end
        if kind == b'IEND':
            break
    if not out.endswith(b'IEND\xaeB`\x82'):
        fail('the PNG has no end')
    open(dst, 'wb').write(bytes(out))


def write_tif(a, ch, dst):
    """A fresh TIFF with no metadata: grey float as 32-bit float, grey signed or wide integers as
    32-bit integers (lossless for every value that fits); other kinds with tifffile if installed."""
    im = None
    if ch == 1 and a.dtype.kind == 'f':
        im = Image.fromarray(a.astype(np.float32), 'F')
    elif ch == 1 and a.dtype.kind in 'iu' and a.min() >= -2**31 and a.max() < 2**31:
        im = Image.fromarray(a.astype(np.int32), 'I')
    if im is not None:
        im.save(dst, 'TIFF', compression='tiff_adobe_deflate')
        return
    if tifffile is None:
        fail(f'images of {ch} channels of {a.dtype} need tifffile, which is not installed; send 8-bit colour or a grey image')
    tifffile.imwrite(dst, a, photometric='rgb' if ch in (3, 4) else 'minisblack', compression='zlib',
                     metadata=None, description=None, software=None, datetime=None)


def draw(base, label):
    im = pil8(base)
    d = ImageDraw.Draw(im)
    r = max(4, int(max(im.size) / 150))
    lw = max(1, int(max(im.size) / 500))
    col = (255, 60, 60)
    kind = (label or {}).get('kind')
    for p in (label or {}).get('points') or []:
        x, y = p['x'], p['y']
        d.ellipse([x - r, y - r, x + r, y + r], outline=col, width=lw)
        d.line([x - 2 * r, y, x + 2 * r, y], fill=col, width=lw)
        d.line([x, y - 2 * r, x, y + 2 * r], fill=col, width=lw)
    for b in (label or {}).get('boxes') or []:
        d.rectangle([b['x'], b['y'], b['x'] + b['w'], b['y'] + b['h']], outline=col, width=lw)
        if b.get('class'):
            d.text((b['x'] + lw + 1, b['y'] + lw + 1), str(b['class']), fill=col)
    if kind == 'classes':
        names = label.get('classes') or ([label['class']] if label.get('class') else [])
        d.rectangle([0, 0, 8 + 7 * len(', '.join(names)), 18], fill=(0, 0, 0))
        d.text((4, 3), ', '.join(names), fill=(255, 255, 255))
    if kind == 'values':
        txt = ', '.join(f'{k} {v}' for k, v in (label.get('values') or {}).items())[:120]
        d.rectangle([0, 0, 8 + 7 * len(txt), 18], fill=(0, 0, 0))
        d.text((4, 3), txt, fill=(255, 255, 255))
    return im


# A PNG is copied as it is only when its IHDR (bit depth, colour type) is what was decoded, so the file and
# the recorded dtype and channels agree: 8-bit grey, RGB, RGBA (and grey+alpha read as RGBA is re-encoded).
PNG_SAME = {('uint8', 1): ((8, 0),), ('uint8', 3): ((8, 2),), ('uint8', 4): ((8, 6),), ('uint16', 1): ((16, 0),)}


def ingest(job):
    out = job['outDir']
    raw = read(job['raw'], job['rawType'])
    if raw.ndim not in (2, 3) or (raw.ndim == 3 and raw.shape[2] not in (1, 3, 4)):
        fail('the raw image must be one grey or colour image')
    if raw.ndim == 3 and raw.shape[2] == 1:
        raw = raw[..., 0]
    h, w = raw.shape[:2]
    areas = job.get('blank') or []
    for r in areas:
        if r['x'] >= w or r['y'] >= h:
            fail(f'a blank area starts outside the image ({w} x {h} px)')
    a = blank(raw, areas)
    ch = 1 if a.ndim == 2 else a.shape[2]
    info = {'width': int(w), 'height': int(h), 'channels': int(ch), 'dtype': str(a.dtype), 'bitDepth': int(a.dtype.itemsize * 8)}
    if job['rawType'] == 'image/jpeg':
        if areas:
            pil8(a).save(os.path.join(out, 'raw.jpg'), 'JPEG', quality=95)
        else:
            strip_jpeg(job['raw'], os.path.join(out, 'raw.jpg'))
        info.update(file='raw.jpg', type='image/jpeg')
    elif job['rawType'] == 'image/png' and not areas and png_header(job['raw']) in PNG_SAME.get((str(a.dtype), ch), ()):
        strip_png(job['raw'], os.path.join(out, 'raw.png'))
        info.update(file='raw.png', type='image/png')
    elif a.dtype == np.uint8 and ch in (1, 3, 4):
        Image.fromarray(a).save(os.path.join(out, 'raw.png'), 'PNG', compress_level=1)
        info.update(file='raw.png', type='image/png')
    elif a.dtype == np.uint16 and ch == 1:
        Image.fromarray(a.astype('<u2'), 'I;16').save(os.path.join(out, 'raw.png'), 'PNG', compress_level=1)
        info.update(file='raw.png', type='image/png')
    else:
        write_tif(a, ch, os.path.join(out, 'raw.tif'))
        info.update(file='raw.tif', type='image/tiff')
    if job.get('frame'):
        mk = framed(a, job['frame'])
        save_framed(mk, os.path.join(out, 'marked.jpg'))
        return {'raw': info, 'marked': {'file': 'marked.jpg', 'width': mk.size[0], 'height': mk.size[1]}}
    if job.get('marked'):
        m = read(job['marked'], job['markedType'])
        mh, mw = m.shape[:2]
        mk = pil8(blank(m, areas, mw / w, mh / h))
    else:
        mk = draw(a, job.get('label'))
    mk.save(os.path.join(out, 'marked.jpg'), 'JPEG', quality=90)
    return {'raw': info, 'marked': {'file': 'marked.jpg', 'width': mk.size[0], 'height': mk.size[1]}}


def preview(job):
    path = job['file']
    kind = 'image/tiff' if path.endswith('.tif') else 'image/png' if path.endswith('.png') else 'image/jpeg'
    im = pil8(read(path, kind))
    im.thumbnail((job.get('max', 1024), job.get('max', 1024)))
    buf = io.BytesIO()
    im.save(buf, 'PNG')
    import base64
    return {'png': base64.b64encode(buf.getvalue()).decode('ascii'), 'width': im.size[0], 'height': im.size[1]}


if __name__ == '__main__':
    try:
        job = json.loads(sys.stdin.read())
        mode = job.get('mode')
        res = ingest(job) if mode == 'ingest' else remark(job) if mode == 'remark' else preview(job)
        print(json.dumps(res))
    except Fail as e:
        print(json.dumps({'error': str(e)}))
    except Exception as e:  # noqa: BLE001 - one message back to the writer
        fail(f'the image could not be read: {type(e).__name__}')
