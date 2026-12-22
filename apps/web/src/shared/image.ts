// Images picked in the browser, shrunk before upload (book covers, profile pictures, an organization's logo).

/**
 * Shrinks a photo or scan to a JPEG of at most `maxSide` pixels and returns it
 * as base64 (no data: prefix). Keeps uploads small on slow connections.
 */
export async function shrinkToJpeg(file: File, maxSide: number): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.fillStyle = '#fff'; // transparent PNGs get a white background, not black
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
}

/** Base64 text's size in bytes. */
const bytesOf = (base64: string) => Math.floor((base64.length * 3) / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

/**
 * An organization's logo as it is sent (Master Control → Branding): at most `maxSide` pixels a side, as PNG (it keeps
 * a transparent background) or, when that is still over `maxBytes`, as JPEG on white. PDF letterheads can draw only
 * those two. Throws 'TOO_LARGE' when even the JPEG is too big.
 */
export async function logoForUpload(file: File, maxSide = 512, maxBytes = 500_000): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas unavailable');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL('image/png').split(',')[1];
  if (bytesOf(png) <= maxBytes) {
    bitmap.close();
    return png;
  }
  ctx.globalCompositeOperation = 'destination-over'; // white goes behind what is drawn, not over it
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  bitmap.close();
  const jpeg = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  if (bytesOf(jpeg) > maxBytes) throw new Error('TOO_LARGE');
  return jpeg;
}
