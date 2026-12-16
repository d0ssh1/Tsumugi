# Лист-образец: чёткие знаки в сетке, чтобы модель рисовала предмет вокруг точных черт.
import sys
from PIL import Image, ImageDraw, ImageFont
out, cols, chars = sys.argv[1], int(sys.argv[2]), sys.argv[3]
rows = -(-len(chars) // cols); cell = 512
img = Image.new('RGB', (cols * cell, rows * cell), 'white'); d = ImageDraw.Draw(img)
font = ImageFont.truetype('C:/Windows/Fonts/YuGothB.ttc', 380)
for i, ch in enumerate(chars):
    x, y = (i % cols) * cell, (i // cols) * cell
    d.rectangle([x, y, x + cell - 1, y + cell - 1], outline=(210, 210, 210), width=3)
    b = d.textbbox((0, 0), ch, font=font)
    d.text((x + (cell - (b[2] - b[0])) / 2 - b[0], y + (cell - (b[3] - b[1])) / 2 - b[1]), ch, font=font, fill=(30, 110, 255))
img.save(out); print(out, img.size)
