import { MAX_IMAGE_BYTES } from '../constants';
import type { ImagePayload } from '../types';

export interface Attachment {
  id: string;
  name: string;
  /** blob: address of the preview. Release with URL.revokeObjectURL. */
  preview: string;
  payload: ImagePayload;
  resized: boolean;
}

const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_SIDE = 8000;

/** Sizes to try in order, largest first, never enlarging. */
export function scaleSteps(width: number, height: number, sides = [3200, 2400, 1800, 1200, 800]): { width: number; height: number }[] {
  const longest = Math.max(width, height);
  const steps = sides.filter((side) => side < longest);
  if (longest <= MAX_SIDE && (steps.length === 0 || longest > steps[0]!)) steps.unshift(longest);
  return steps.map((side) => ({
    width: Math.max(1, Math.round((width * side) / longest)),
    height: Math.max(1, Math.round((height * side) / longest)),
  }));
}

async function toBase64(blob: Blob): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(',') + 1);
}

async function shrink(bitmap: ImageBitmap, name: string): Promise<Blob> {
  for (const { width, height } of scaleSteps(bitmap.width, bitmap.height)) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) break;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
  }
  throw new Error(`No se pudo achicar "${name}" por debajo de 5 MB.`);
}

export async function prepareImage(file: File): Promise<Attachment> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`"${file.name}" no es una imagen que el navegador pueda leer.`);
  }
  try {
    const fits = ACCEPTED.includes(file.type) && file.size <= MAX_IMAGE_BYTES && Math.max(bitmap.width, bitmap.height) <= MAX_SIDE;
    const blob = fits ? file : await shrink(bitmap, file.name);
    return {
      id: `${Date.now()}-${Math.random()}`,
      name: file.name,
      preview: URL.createObjectURL(blob),
      payload: { media_type: blob.type as ImagePayload['media_type'], data: await toBase64(blob) },
      resized: !fits,
    };
  } finally {
    bitmap.close();
  }
}
