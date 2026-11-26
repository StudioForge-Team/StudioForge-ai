/**
 * Derives the tint used by the UV-free triplanar material preview from the baked albedo.
 *
 * The generated meshes have white vertex colours and a white atlas gutter, so sampling either
 * directly makes the diagnostic read as blue-grey clay under the viewport's cool fill light.
 * The surface average is taken from opaque, non-gutter pixels and lifted to a readable linear
 * luminance while preserving hue.
 */
export type TriplanarTint = [number, number, number];

export function deriveTriplanarTint(pixels: ArrayLike<number>): TriplanarTint | null {
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 250) continue;
    // White atlas gutter and halos must not wash the material tint out.
    if (pixels[i] > 245 && pixels[i + 1] > 245 && pixels[i + 2] > 245) continue;
    red += pixels[i];
    green += pixels[i + 1];
    blue += pixels[i + 2];
    count += 1;
  }
  if (!count) return null;
  const linear = (channel: number): number => {
    const value = channel / count / 255;
    return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  };
  const rgb: TriplanarTint = [linear(red), linear(green), linear(blue)];
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const lift = luminance > 0.0005 ? Math.min(4, 0.24 / luminance) : 1;
  return [
    Math.min(1, rgb[0] * lift),
    Math.min(1, rgb[1] * lift),
    Math.min(1, rgb[2] * lift),
  ];
}
