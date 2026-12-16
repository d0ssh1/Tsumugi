# darkimg.py <dir>: для каждой <hex>.webp делает <hex>.dark.webp — белый фон → цвет карточки, серые линии → светлые, синий остаётся.
import sys, glob, os
from PIL import Image
import numpy as np
BG = np.array([0x1a, 0x1e, 0x2d], float); LIGHT = np.array([0xe8, 0xeb, 0xf2], float)
for f in glob.glob(os.path.join(sys.argv[1], '*.webp')):
    if f.endswith('.dark.webp'): continue
    a = np.asarray(Image.open(f).convert('RGB')).astype(float)
    mx, mn = a.max(2), a.min(2); sat = (mx - mn) / np.maximum(mx, 1)
    L = a.mean(2) / 255.0
    grey = BG + (1 - L)[..., None] * (LIGHT - BG)          # белое → фон, чёрное → светлое
    w = np.clip((sat - 0.25) / 0.25, 0, 1)[..., None]       # насыщенные (синие) пиксели сохраняем
    blue = a * 1.0 + np.array([20, 30, 40]) * (1 - L)[..., None] * 0  # синий как есть
    out = grey * (1 - w) + blue * w
    Image.fromarray(np.clip(out, 0, 255).astype('uint8')).save(f[:-5] + '.dark.webp', quality=88)
    print(os.path.basename(f))
