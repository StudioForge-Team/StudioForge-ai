"""Generate the StudioForge AI app icon: a forged S on a deep, faceted cobalt tile.

Writes build/icon.png (512px), build/icon.ico (multi-size) and build/icon.icns (macOS). Requires
Pillow. The committed icon files are used by the app and installers; this script is the source
recipe.
"""
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

OUT = Path(__file__).parent
SIZE = 1024
FONT_CANDIDATES = (
    Path("C:/Windows/Fonts/segoeuib.ttf"),
    Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
    Path("/System/Library/Fonts/Supplemental/Arial.ttf"),
    Path("/System/Library/Fonts/Helvetica.ttc"),
    Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
)


def rounded_mask(radius=230, inset=18):
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (inset, inset, SIZE - 1 - inset, SIZE - 1 - inset), radius=radius, fill=255
    )
    return mask


def vertical_gradient(top, bottom):
    image = Image.new("RGBA", (SIZE, SIZE))
    pixels = image.load()
    for y in range(SIZE):
        amount = y / (SIZE - 1)
        color = tuple(round(top[i] + (bottom[i] - top[i]) * amount) for i in range(3)) + (255,)
        for x in range(SIZE):
            pixels[x, y] = color
    return image


def colorize(mask, top, bottom):
    out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    out.paste(vertical_gradient(top, bottom), (0, 0), mask)
    return out


def star(draw, cx, cy, radius, color, points=4, inner=0.23):
    vertices = []
    for index in range(points * 2):
        angle = -math.pi / 2 + index * math.pi / points
        distance = radius if index % 2 == 0 else radius * inner
        vertices.append((cx + math.cos(angle) * distance, cy + math.sin(angle) * distance))
    draw.polygon(vertices, fill=color)


def build_tile():
    mask = rounded_mask()
    base = vertical_gradient((22, 42, 100), (6, 9, 22))

    planes = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    draw = ImageDraw.Draw(planes)
    draw.polygon([(18, 18), (660, 18), (220, 640), (18, 780)], fill=(64, 101, 210, 30))
    draw.polygon([(1006, 360), (1006, 1006), (560, 1006), (970, 610)], fill=(96, 56, 210, 26))
    draw.polygon([(300, 1006), (1006, 1006), (1006, 610)], fill=(5, 8, 18, 90))
    for x in range(-200, 1300, 104):
        draw.line((x, 0, x + 430, 1024), fill=(117, 157, 255, 10), width=2)
    for y in range(90, 1024, 128):
        draw.line((0, y, 1024, y), fill=(117, 157, 255, 7), width=1)

    halo = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(halo).ellipse((200, 180, 824, 824), fill=(74, 132, 255, 160))
    halo = halo.filter(ImageFilter.GaussianBlur(125))

    base = Image.alpha_composite(base, planes)
    base = Image.alpha_composite(base, halo)

    rim_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(rim_mask).rounded_rectangle(
        (18, 18, SIZE - 19, SIZE - 19), radius=230, outline=255, width=7
    )
    base = Image.alpha_composite(base, colorize(rim_mask, (152, 179, 255), (91, 69, 224)))

    gloss = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).polygon(
        [(18, 250), (18, 18), (760, 18), (470, 300)], fill=(190, 216, 255, 18)
    )
    base = Image.alpha_composite(base, gloss)

    clipped = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    clipped.paste(base, (0, 0), mask)
    return clipped


def letter_mask():
    font_path = next((path for path in FONT_CANDIDATES if path.exists()), None)
    if not font_path:
        raise SystemExit("No usable bold font found for build/make-icon.py")
    font = ImageFont.truetype(str(font_path), 648)
    mask = Image.new("L", (SIZE, SIZE), 0)
    draw = ImageDraw.Draw(mask)
    box = draw.textbbox((0, 0), "S", font=font)
    x = (SIZE - (box[2] - box[0])) / 2 - box[0]
    y = (SIZE - (box[3] - box[1])) / 2 - box[1]
    draw.text((x, y), "S", font=font, fill=255)
    return mask


def build_icon():
    base = build_tile()
    text = letter_mask()

    shadow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    shadow.paste((0, 2, 10, 245), (20, 28), text)
    base = Image.alpha_composite(base, shadow.filter(ImageFilter.GaussianBlur(22)))

    extrusion = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    extrusion.paste(colorize(text, (55, 86, 220), (42, 26, 140)), (14, 19), text)
    base = Image.alpha_composite(base, extrusion)

    bevel = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    bevel.paste(colorize(text, (72, 210, 255), (118, 86, 255)), (-4, -5), text)
    base = Image.alpha_composite(base, bevel)

    glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    glow.paste((65, 113, 255, 150), (0, 0), text)
    base = Image.alpha_composite(base, glow.filter(ImageFilter.GaussianBlur(44)))

    base = Image.alpha_composite(base, colorize(text, (255, 255, 255), (181, 205, 255)))

    highlight = ImageChops.subtract(text, ImageChops.offset(text, 4, 5))
    shine = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    shine.paste((235, 246, 255, 170), (0, 0), highlight)
    base = Image.alpha_composite(base, shine)

    spark_glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    star(ImageDraw.Draw(spark_glow), 774, 238, 49, (100, 196, 255, 230))
    base = Image.alpha_composite(base, spark_glow.filter(ImageFilter.GaussianBlur(18)))
    draw = ImageDraw.Draw(base)
    star(draw, 774, 238, 35, (238, 250, 255, 255))
    star(draw, 834, 315, 12, (141, 193, 255, 235))
    for x, y, radius in ((723, 286, 6), (806, 203, 5)):
        spark = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        star(ImageDraw.Draw(spark), x, y, radius * 2, (116, 180, 255, 150))
        base = Image.alpha_composite(base, spark.filter(ImageFilter.GaussianBlur(5)))
        star(ImageDraw.Draw(base), x, y, radius, (226, 242, 255, 220))
    return base


if __name__ == "__main__":
    icon = build_icon()
    icon.save(OUT / "icon.icns", format="ICNS")
    icon.resize((512, 512), Image.Resampling.LANCZOS).save(OUT / "icon.png", optimize=True)
    icon.save(
        OUT / "icon.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print("wrote build/icon.png, build/icon.ico and build/icon.icns")
