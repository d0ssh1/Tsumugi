# slice.py <img> <cols> <rows> <chars, '.' = пропустить> <outdir>: режет сетку на ячейки, обрезает поля, сохраняет 512px webp+png.
import sys
from PIL import Image, ImageOps
src, cols, rows, chars, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5]
im = Image.open(src).convert('RGB'); W, H = im.size; cw, ch = W/cols, H/rows
for i, c in enumerate(chars):
    if c == '.': continue
    x, y = i % cols, i // cols; pad = int(min(cw, ch)*0.03)
    cell = im.crop((int(x*cw)+pad, int(y*ch)+pad, int((x+1)*cw)-pad, int((y+1)*ch)-pad))
    g = ImageOps.invert(cell.convert('L')).point(lambda v: 255 if v > 40 else 0); bb = g.getbbox()
    if bb:
        m = int(cell.width*0.06); bb = (max(bb[0]-m,0), max(bb[1]-m,0), min(bb[2]+m,cell.width), min(bb[3]+m,cell.height))
        cell = cell.crop(bb)
    s = max(cell.size); sq = Image.new('RGB', (s, s), (255,255,255)); sq.paste(cell, ((s-cell.width)//2, (s-cell.height)//2))
    sq = sq.resize((512,512), Image.LANCZOS); name = '%x' % ord(c)
    sq.save(f'{out}/{name}.webp', quality=88); sq.save(f'{out}/{name}.png'); print(c, name)
