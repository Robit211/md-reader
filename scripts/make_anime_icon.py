# 二次元图标合成：SD 生图 → 圆角透明角 + 右下角「M↓」徽章 → 多尺寸 ico
# 用法：python scripts/make_anime_icon.py <源图.png> [--preview-only]
# 不带 --preview-only 时输出 assets/icon.ico + assets/icon.png
import os
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), "..")
ASSETS = os.path.join(ROOT, "assets")
ACCENT = (37, 99, 235, 255)     # 与旧版 M↓ 图标一致的蓝
BADGE_BG = (37, 99, 235, 255)
WHITE = (255, 255, 255, 255)
FONT = "C:/Windows/Fonts/segoeuib.ttf"
S = 1024
CORNER_RATIO = 0.24  # 圆角半径/边长


def rounded(img, ratio=CORNER_RATIO):
    size = img.size[0]
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * ratio), fill=255)
    out = img.convert("RGBA")
    out.putalpha(m)
    return out


def draw_arrow(d, ax, ay, w, h, fill):
    """下箭头：竖杆 + 三角头，w=总宽, h=总高"""
    shaft_w = w * 0.36
    head_h = h * 0.44
    sx = ax + (w - shaft_w) / 2
    d.rectangle([sx, ay, sx + shaft_w, ay + h - head_h], fill=fill)
    d.polygon(
        [
            (ax, ay + h - head_h),
            (ax + w, ay + h - head_h),
            (ax + w / 2, ay + h),
        ],
        fill=fill,
    )


def add_badge(img):
    """右下角 M↓ 徽章：蓝底白字，矢量绘制，小尺寸下依然可辨认"""
    size = img.size[0]
    s = size / S
    b = int(300 * s)  # 徽章边长
    m = int(52 * s)   # 距右下角边距
    x1, y1 = size - m, size - m
    x0, y0 = x1 - b, y1 - b

    overlay = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(b * 0.28), fill=BADGE_BG,
                        outline=(255, 255, 255, 230), width=max(1, int(14 * s)))

    font = ImageFont.truetype(FONT, int(b * 0.52))
    glyph_h = b * 0.62
    m_w = d.textbbox((0, 0), "M", font=font, anchor="lm")[2]
    arrow_w = b * 0.34
    gap = b * 0.10
    total = m_w + gap + arrow_w
    gx = x0 + (b - total) / 2
    cy = (y0 + y1) / 2

    d.text((gx + m_w / 2, cy), "M", font=font, fill=WHITE, anchor="lm")
    draw_arrow(d, gx + m_w + gap, cy - glyph_h / 2, arrow_w, glyph_h, WHITE)

    return Image.alpha_composite(img, overlay)


def compose(src, badge=True):
    img = Image.open(src).convert("RGBA")
    if img.size[0] != S:
        img = img.resize((S, S), Image.LANCZOS)
    img = rounded(img)
    if badge:
        img = add_badge(img)
    return img


def save_ico(img, path):
    base = img.resize((256, 256), Image.LANCZOS)
    base.save(
        path,
        format="ICO",
        sizes=[(256, 256), (128, 128), (96, 96), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
    )


if __name__ == "__main__":
    src = sys.argv[1]
    preview_only = "--preview-only" in sys.argv
    out = compose(src)
    if preview_only:
        dest = os.path.splitext(src)[0] + "-final.png"
        out.resize((256, 256), Image.LANCZOS).save(dest)
        print("preview:", os.path.abspath(dest))
    else:
        os.makedirs(ASSETS, exist_ok=True)
        save_ico(out, os.path.join(ASSETS, "icon.ico"))
        out.resize((256, 256), Image.LANCZOS).save(os.path.join(ASSETS, "icon.png"))
        print("icon written:", os.path.abspath(os.path.join(ASSETS, "icon.ico")))
