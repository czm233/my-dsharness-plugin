#!/usr/bin/env python3
"""从游戏截图里取一条「边框剖面」，重画成四边等厚、四角同半径的标准圆角牌框。

原截图本身不干净：第二张卡的右侧镶边多出一截、上下镶边各被裁掉几像素，
四个角的做法也不一致（外圈是圆角、内侧刻线却是 45° 切角）。直接拿来当素材，
渲染出来就会「左边齐、右边宽、四角不圆」。

做法：
1. 在左侧中间位置沿法线取一条剖面（t=0 是外缘，t=T 是内缘），
   这条剖面自带原图的外缘高光、紫色带身和内侧刻线；
2. 取四条边带身的平均色，作为该边的染色系数（保留原图紫/绿/蓝的走向）；
3. 用带符号距离场画一个半径 R 的圆角矩形描边，厚度处处等于 T：
   - 圈外透明
   - 圈内按剖面着色，并按角度在两邻边的染色之间插值
   - 圈内更深处透明（黑面由 CSS 提供）
"""
import math
import pathlib

import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'assets' / 'frame-source.png'
TARGET = ROOT / 'assets' / 'frame.png'

CARD = (362, 738, 0, 619)   # 第二张卡：左 362、右 738（右侧多出的一截已裁掉）
THICKNESS = 26              # 镶边厚度（源图像素）
RADIUS = 26                 # 外圆角半径，与厚度同量级看起来最顺
SAMPLES = 8                 # 剖面里取带身平均色的区间


def load_card():
    image = Image.open(SOURCE).convert('RGB')
    x0, x1, y0, y1 = CARD
    return np.asarray(image.crop((x0, y0, x1, y1))).astype(float)


def profile_from_left(card):
    """左侧 t=0..T-1 的剖面色带（t 从外缘往内）。"""
    h, w, _ = card.shape
    y = int(h * 0.28)  # 避开侧边中段的凸台
    return card[y, 0:THICKNESS].copy()


def edge_mean(profile):
    return profile[SAMPLES:THICKNESS - SAMPLES].mean(0)


def rounded_rect_ink(x, y, w, h, r):
    """到圆角矩形边界的距离，向内为正。"""
    cx, cy = w / 2.0, h / 2.0
    qx = abs(x - cx) - (cx - r)
    qy = abs(y - cy) - (cy - r)
    outside = math.hypot(max(qx, 0.0), max(qy, 0.0))
    inside = min(max(qx, qy), 0.0)
    signed = outside + inside - r
    return -signed


def nearest_edges(x, y, w, h):
    """返回左右、上下两组权重（用于染色插值）。"""
    return (x / w, 1.0 - x / w), (y / h, 1.0 - y / h)


def main():
    card = load_card()
    h, w, _ = card.shape
    profile = profile_from_left(card)

    # 四条边的带身平均色：上/下取 x=25% 处，左/右取 y=28% / 72% 处，都是为了避开中段凸台
    top = card[0:THICKNESS, int(w * 0.25)].copy()
    bottom = card[h - THICKNESS:h, int(w * 0.25)][::-1].copy()
    left = profile
    right = card[int(h * 0.72), w - THICKNESS:w][::-1].copy()
    colors = {
        'left': edge_mean(left),
        'right': edge_mean(right),
        'top': edge_mean(top),
        'bottom': edge_mean(bottom),
    }
    base = colors['left']

    out = np.zeros((h, w, 4), dtype=np.uint8)
    for y in range(h):
        for x in range(w):
            ink = rounded_rect_ink(x + 0.5, y + 0.5, w, h, RADIUS)
            if ink <= 0 or ink >= THICKNESS:
                continue
            t = min(int(round(ink - 0.5)), THICKNESS - 1)

            (wl, wr), (wt, wb) = nearest_edges(x, y, w, h)
            horizontal = (profile[t] * colors['left'] / np.maximum(base, 1)) * wl + (
                profile[t] * colors['right'] / np.maximum(base, 1)
            ) * wr
            vertical = (profile[t] * colors['top'] / np.maximum(base, 1)) * wt + (
                profile[t] * colors['bottom'] / np.maximum(base, 1)
            ) * wb
            left_weight = min(1.0, wl + wr)
            color = horizontal * (1 - left_weight * 0.5) + vertical * (left_weight * 0.5)
            color = np.clip(color, 0, 255)

            # 内缘 2px 做一点羽化，缩放后不出现硬边
            alpha = 255 if 1.0 <= ink <= THICKNESS - 1.0 else int(255 * max(0.0, min(1.0, ink if ink < 1 else THICKNESS - ink)))
            out[y, x, :3] = color.astype(np.uint8)
            out[y, x, 3] = alpha

    Image.fromarray(out, 'RGBA').save(TARGET)
    print(f'frame.png 已重画：{w}x{h}，镶边 {THICKNESS}px，圆角 {RADIUS}px')


if __name__ == '__main__':
    main()