export type CameraCrop = { x: number; y: number; width: number; height: number };
export type ImageSize = { width: number; height: number };
export type CropCorner = 'nw' | 'ne' | 'sw' | 'se';
export type CropPoint = { x: number; y: number };

export const fullFrame: CameraCrop = { x: 0, y: 0, width: 1, height: 1 };
const minExtent = 0.0001;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function normalizeCrop(crop?: CameraCrop): CameraCrop | undefined {
  if (!crop || ![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ||
      crop.width <= 0 || crop.height <= 0) return undefined;
  const x = clamp(crop.x, 0, 1 - minExtent);
  const y = clamp(crop.y, 0, 1 - minExtent);
  return { x, y, width: clamp(crop.width, minExtent, 1 - x), height: clamp(crop.height, minExtent, 1 - y) };
}

export function cropFromPoints(start: CropPoint, end: CropPoint): CameraCrop {
  const x = clamp(Math.min(start.x, end.x), 0, 1 - minExtent);
  const y = clamp(Math.min(start.y, end.y), 0, 1 - minExtent);
  return {
    x, y,
    width: clamp(Math.max(start.x, end.x) - x, minExtent, 1 - x),
    height: clamp(Math.max(start.y, end.y) - y, minExtent, 1 - y),
  };
}

export function moveCrop(crop: CameraCrop, dx: number, dy: number): CameraCrop {
  return { ...crop, x: clamp(crop.x + dx, 0, 1 - crop.width), y: clamp(crop.y + dy, 0, 1 - crop.height) };
}

export function resizeCrop(crop: CameraCrop, corner: CropCorner, dx: number, dy: number): CameraCrop {
  let { x, y } = crop;
  let right = x + crop.width, bottom = y + crop.height;
  if (corner.endsWith('w')) x = clamp(x + dx, 0, right - minExtent);
  else right = clamp(right + dx, x + minExtent, 1);
  if (corner.startsWith('n')) y = clamp(y + dy, 0, bottom - minExtent);
  else bottom = clamp(bottom + dy, y + minExtent, 1);
  return { x, y, width: right - x, height: bottom - y };
}

export function editCropValue(crop: CameraCrop, field: keyof CameraCrop, value: number): CameraCrop {
  if (!Number.isFinite(value)) return crop;
  const next = { ...crop, [field]: clamp(value, field === 'width' || field === 'height' ? minExtent : 0, 1) };
  return normalizeCrop(next) ?? crop;
}

/** Fit the whole selection inside the widget. Any unused area becomes letterboxing. */
export function containedSize(source: ImageSize, container: ImageSize, crop = fullFrame): ImageSize {
  const width = source.width * crop.width, height = source.height * crop.height;
  if (width <= 0 || height <= 0 || container.width <= 0 || container.height <= 0) return { width: 0, height: 0 };
  if (container.width * height <= container.height * width) {
    return { width: container.width, height: container.width * height / width };
  }
  return { width: container.height * width / height, height: container.height };
}
