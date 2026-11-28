from pathlib import Path

from PIL import Image


WEB = Path(__file__).resolve().parents[1]
SOURCE = WEB.parents[1] / 'assets'
SRC_OUT = WEB / 'src' / 'assets'
PUBLIC_OUT = WEB / 'public'
QUALITY = 88


def scale_to_width(image: Image.Image, width: int) -> Image.Image:
    height = round(image.height * width / image.width)
    return image.resize((width, height), Image.Resampling.LANCZOS)


def scale_to_height(image: Image.Image, height: int) -> Image.Image:
    width = round(image.width * height / image.height)
    return image.resize((width, height), Image.Resampling.LANCZOS)


def write_webp(image: Image.Image, path: Path) -> None:
    image.save(path, 'WEBP', quality=QUALITY, method=6)
    print(f'{path.relative_to(WEB)}: {path.stat().st_size} bytes')


def write_png(image: Image.Image, path: Path, quantize: bool = False) -> None:
    output = image.quantize(colors=256, method=Image.Quantize.FASTOCTREE) if quantize else image
    output.save(path, 'PNG', optimize=True)
    print(f'{path.relative_to(WEB)}: {path.stat().st_size} bytes')


def main() -> None:
    SRC_OUT.mkdir(parents=True, exist_ok=True)
    PUBLIC_OUT.mkdir(parents=True, exist_ok=True)

    brand = Image.open(SOURCE / 'campusos_brand.png').convert('RGBA')
    for width in (520, 1040):
        resized = scale_to_width(brand, width)
        write_webp(resized, SRC_OUT / f'campusos_brand_{width}.webp')
        write_png(resized, SRC_OUT / f'campusos_brand_{width}.png')

    logo = Image.open(SOURCE / 'campusos_logo.png').convert('RGBA')
    for height in (112, 224):
        resized = scale_to_height(logo, height)
        write_webp(resized, SRC_OUT / f'campusos_logo_{resized.width}.webp')
        write_png(resized, SRC_OUT / f'campusos_logo_{resized.width}.png')

    favicon = Image.open(SOURCE / 'campusos_favicon.png').convert('RGBA')
    icons = {}
    for size in (16, 32, 48, 180):
        resized = favicon.resize((size, size), Image.Resampling.LANCZOS)
        icons[size] = resized
        target = PUBLIC_OUT / (
            'apple-touch-icon.png' if size == 180 else f'favicon-{size}x{size}.png'
        )
        write_png(resized, target, quantize=True)

    ico_path = PUBLIC_OUT / 'favicon.ico'
    icons[48].quantize(colors=256, method=Image.Quantize.FASTOCTREE).convert('RGBA').save(
        ico_path, 'ICO', sizes=[(16, 16), (32, 32), (48, 48)]
    )
    print(f'{ico_path.relative_to(WEB)}: {ico_path.stat().st_size} bytes')


if __name__ == '__main__':
    main()
