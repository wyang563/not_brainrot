export function setPixel(
  pixels: Uint8Array | Uint32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: number,
): void {
  if (x >= 0 && x < width && y >= 0 && y < height) pixels[y * width + x] = color;
}

export function fillRect(
  pixels: Uint8Array | Uint32Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  rectWidth: number,
  rectHeight: number,
  color: number,
): void {
  const x1 = x0 + rectWidth;
  const y1 = y0 + rectHeight;
  for (let y = y0; y < y1; y++) {
    if (y < 0 || y >= height) continue;
    const row = y * width;
    for (let x = x0; x < x1; x++) {
      if (x >= 0 && x < width) pixels[row + x] = color;
    }
  }
}

export function drawHLine(
  pixels: Uint8Array | Uint32Array,
  width: number,
  height: number,
  x0: number,
  x1: number,
  y: number,
  color: number,
): void {
  if (y < 0 || y >= height) return;
  const end = Math.min(width - 1, x1);
  const row = y * width;
  for (let x = Math.max(0, x0); x <= end; x++) pixels[row + x] = color;
}
