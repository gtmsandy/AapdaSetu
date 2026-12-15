/**
 * Field media preparation (FR-4.1). Photos are downscaled in the browser before
 * upload (phone photos are 3–8 MB; a 1600 px JPEG is ~300 KB, which matters on a
 * weak field connection). Videos are sent as recorded, up to the server limit.
 */
import type { AttachmentDTO } from '@cockpit/protocol';
import { ApiError } from '../api';

export const MAX_IMAGE_EDGE = 1600;
export const VIDEO_MAX_BYTES = 30 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];

/** Target size keeping aspect ratio; never upscales. */
export function fitWithin(w: number, h: number, max = MAX_IMAGE_EDGE): { w: number; h: number } {
  if (w <= max && h <= max) return { w, h };
  const k = max / Math.max(w, h);
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

/** What we will upload, or a plain-English reason we cannot. */
export function checkFile(f: { type: string; size: number }): string | null {
  if (VIDEO_TYPES.includes(f.type)) return f.size > VIDEO_MAX_BYTES ? `This video is ${(f.size / 1024 / 1024).toFixed(0)} MB. The limit is 30 MB (about 20–30 seconds from a phone).` : null;
  if (f.type.startsWith('image/')) return null; // re-encoded to JPEG below, whatever the source format the browser can decode
  return 'Only photos and short videos can be shared.';
}

export async function prepareImage(file: File, maxEdge = MAX_IMAGE_EDGE): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const { w, h } = fitWithin(bmp.width, bmp.height, maxEdge);
  // Small files in an accepted format go as they are.
  if (w === bmp.width && h === bmp.height && IMAGE_TYPES.includes(file.type) && file.size < 1.5 * 1024 * 1024) {
    bmp.close();
    return file;
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Could not process the photo'))), 'image/jpeg', maxEdge < MAX_IMAGE_EDGE ? 0.7 : 0.82));
}

export async function upload(incidentId: string, blob: Blob, onProgress?: (fraction: number) => void): Promise<AttachmentDTO> {
  // XHR rather than fetch: upload progress matters on a slow field connection.
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/incidents/${incidentId}/attachments`);
    x.withCredentials = true;
    x.setRequestHeader('content-type', blob.type);
    x.setRequestHeader('x-aapda-csrf', '1');
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    x.onload = () => {
      let j: { error?: string; message?: string } & Partial<AttachmentDTO> = {};
      try {
        j = JSON.parse(x.responseText || '{}');
      } catch {
        /* non-JSON error page */
      }
      if (x.status === 201) resolve(j as AttachmentDTO);
      else reject(new ApiError(x.status, j.error ?? 'error', j.message ?? `Upload failed (${x.status})`));
    };
    x.onerror = () => reject(new ApiError(0, 'network', 'No connection to the server'));
    x.send(blob);
  });
}
