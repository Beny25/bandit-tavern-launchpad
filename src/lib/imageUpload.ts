/**
 * Client-side token-image upload processing.
 *
 * The Ammora SDK caps the whole metadataURI at 2048 bytes and this app
 * embeds metadata inline as a data: URI, so an uploaded logo must shrink
 * to a tiny thumbnail (the $TAVERN launch used a 64×64 webp). We center-
 * crop square, then walk dimensions/quality down until the caller's
 * `fits` check (exact metadata length with this image) passes.
 */

export type ProcessedImage = {
  dataUri: string;
  width: number;
  height: number;
  /** Approximate decoded byte size of the thumbnail. */
  bytes: number;
};

const SIZES = [128, 96, 64, 48, 32];
const QUALITIES = [0.8, 0.65, 0.5, 0.35, 0.25];
const MAX_FILE_BYTES = 15 * 1024 * 1024;

export async function processImageUpload(
  file: File,
  fits: (dataUri: string) => boolean,
): Promise<ProcessedImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('That file is not an image. Pick a PNG, JPG, WebP, or GIF.');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Image is over 15 MB. Pick a smaller file.');
  }
  let bitmap: ImageBitmap | HTMLImageElement;
  try {
    bitmap = await loadImage(file);
  } catch {
    throw new Error(
      'Could not read that image in this browser (HEIC often fails). Convert it to JPG/PNG and try again.',
    );
  }
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const sx = Math.floor((bitmap.width - side) / 2);
    const sy = Math.floor((bitmap.height - side) / 2);
    for (const size of SIZES) {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas is unavailable in this browser.');
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
      for (const quality of QUALITIES) {
        // WebP first (smallest); some browsers silently fall back to PNG,
        // which is huge — detect that and use JPEG instead.
        let dataUri = canvas.toDataURL('image/webp', quality);
        if (!dataUri.startsWith('data:image/webp')) {
          dataUri = canvas.toDataURL('image/jpeg', quality);
        }
        if (fits(dataUri)) {
          const base64 = dataUri.slice(dataUri.indexOf(',') + 1);
          return {
            dataUri,
            width: size,
            height: size,
            bytes: Math.floor((base64.length * 3) / 4),
          };
        }
      }
    }
  } finally {
    if ('close' in bitmap) bitmap.close();
  }
  throw new Error(
    'Even a 32×32 thumbnail does not fit the 2048-byte on-chain metadata cap with the current name/description. Shorten the description or use an Image URL instead.',
  );
}

/** createImageBitmap with a timeout + <img> fallback for older browsers. */
async function loadImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await Promise.race([
        createImageBitmap(file),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('decode timeout')), 5_000),
        ),
      ]);
    } catch {
      /* fall through to <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // Safe after decode: pixels are in memory, canvas draws still work.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
