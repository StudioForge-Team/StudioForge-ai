/** The chat accepts the same raster formats as the app's image picker. */
export const MAX_CHAT_IMAGE_BYTES = 20 * 1024 * 1024;

const IMAGE_TYPES = /^image\/(?:png|jpe?g|webp|gif)$/i;
const IMAGE_EXTENSIONS = /\.(?:png|jpe?g|webp|gif)$/i;

export type ChatImageFile = {
  name: string;
  type: string;
  size: number;
};

/** A valid image type, or a file with no MIME type but a known image extension. */
export function isChatImageFile(file: ChatImageFile): boolean {
  if (IMAGE_TYPES.test(file.type)) return true;
  return !file.type && IMAGE_EXTENSIONS.test(file.name);
}

/** A short reason the image cannot be attached, or null when it can. */
export function chatImageProblem(file: ChatImageFile): string | null {
  if (!isChatImageFile(file)) return "Attach a PNG, JPG, WebP or GIF image.";
  if (file.size < 1) return "That image is empty.";
  if (file.size > MAX_CHAT_IMAGE_BYTES) return "Images must be 20 MB or smaller.";
  return null;
}
