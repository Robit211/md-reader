# 生成 md-reader 应用图标：assets/icon.ico（多尺寸）+ assets/icon.png（256 预览）
# 运行：python scripts/make_icon.py（需要 Pillow）
import os

from PIL import Image, ImageDraw, ImageFont

S = 1024  # 绘制基准尺寸
RADIUS = 200
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "assets")

TOP = (37, 99, 235)    # #2563eb
BOT = (110, 168, 254)  # #6ea8fe（与应用 accent 色一致）
WHITE = (255, 255, 255, 255)
FONT = "C:/Windows/Fonts/segoeuib.ttf"


def lerp(a, b, t):
    return tuple(int(a[i] * (1 - t) + b[i] * t) for i in range(3))


def gradient(size):
    row = Image.new("RGBA", (1, size))
    px = row.load()
    for y in range(size):
        px[0, y] = lerp(TOP, BOT, y / (size - 1)) + (255,)
    return row.resize((size, size))


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def build(size):
    s = size / S
    img = gradient(size)
    img.putalpha(rounded_mask(size, int(RADIUS * size / S)))

    # 字形画在独立图层上，用 alpha_composite 混合，避免破坏底图 alpha
    overlay = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    font = ImageFont.truetype(FONT, int(size * 0.50))
    mw = d.textbbox((0, 0), "M", font=font, anchor="lm")[2]

    # 布局：M | 间隙 | 下箭头，整体水平垂直居中
    head_w = int(290 * s)   # 三角头宽
    shaft_w = int(115 * s)  # 竖杆宽
    shaft_h = int(300 * s)  # 竖杆长
    head_h = int(170 * s)   # 三角高
    gap = int(90 * s)
    arrow_h = shaft_h + head_h
    total = mw + gap + head_w
    x0 = (size - total) / 2
    cy = size / 2

    def draw_glyphs(dx, dy, fill):
        d.text((x0 + mw / 2 + dx, cy + dy), "M", font=font, fill=fill, anchor="lm")
        ax = x0 + mw + gap
        sx = ax + (head_w - shaft_w) / 2  # 竖杆在三角内居中
        ay = cy - arrow_h / 2
        d.rectangle([sx + dx, ay + dy, sx + shaft_w + dx, ay + shaft_h + dy], fill=fill)
        d.polygon(
            [
                (ax + dx, ay + shaft_h + dy),
                (ax + head_w + dx, ay + shaft_h + dy),
                (ax + head_w / 2 + dx, ay + arrow_h + dy),
            ],
            fill=fill,
        )

    # 轻投影：同字形偏移 8px、alpha 70，经 alpha_composite 正确混合
    draw_glyphs(7 * s, 9 * s, (0, 0, 0, 70))
    draw_glyphs(0, 0, WHITE)

    return Image.alpha_composite(img, overlay)


os.makedirs(OUT_DIR, exist_ok=True)

big = build(S)
big.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT_DIR, "icon.png"))

# ICO：Pillow 会按 sizes 从基准图逐级缩放
big.resize((256, 256), Image.LANCZOS).save(
    os.path.join(OUT_DIR, "icon.ico"),
    format="ICO",
    sizes=[(256, 256), (128, 128), (96, 96), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
)
print("icon written:", os.path.abspath(os.path.join(OUT_DIR, "icon.ico")))
