#!/usr/bin/env python3
"""把 assets/ 里的牌框与图标压成 WebP，再以内联 data URI 写进 client.js。

客户端模块没有文件系统，也不能带鉴权头加载 /api 图片（<img> 会被 401 拒掉），
所以素材只能跟着 client.js 一起发过去。改图后重跑本脚本即可：

    python3 question-cards/scripts/inline-assets.py
"""
import base64
import io
import json
import pathlib

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / 'assets'
CLIENT = ROOT / 'client.js'
BEGIN = '    // BEGIN ASSETS\n'
END = '    // END ASSETS\n'

SOURCES = {
    'frame': ('frame.png', 88),
    'icon1': ('icon1.png', 88),
    'icon2': ('icon2.png', 88),
    'icon3': ('icon3.png', 88),
}


def encode(name, quality):
    path = ASSETS / name
    image = Image.open(path).convert('RGBA')
    buffer = io.BytesIO()
    image.save(buffer, 'WEBP', quality=quality, method=6)
    data = base64.b64encode(buffer.getvalue()).decode('ascii')
    return f'data:image/webp;base64,{data}'


def main():
    entries = {key: encode(src, quality) for key, (src, quality) in SOURCES.items()}
    body = '    const ASSETS = {\n'
    for key, value in entries.items():
        body += f"      {json.dumps(key)}: '{value}',\n"
    body += '    }\n'

    text = CLIENT.read_text()
    start = text.index(BEGIN) + len(BEGIN)
    stop = text.index(END)
    CLIENT.write_text(text[:start] + body + text[stop:])

    total = sum(len(value) for value in entries.values())
    print(f'client.js 已内联 {len(entries)} 个素材，共 {total // 1024} KB base64')


if __name__ == '__main__':
    main()