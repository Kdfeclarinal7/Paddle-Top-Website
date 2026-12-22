import { supabase } from '../lib/supabase';

const bucket = 'paddle-photos';
const types = ['image/jpeg', 'image/png', 'image/webp'];
export type PaddlePhoto = { detail: Blob; thumb: Blob };

export function photoUrl(id: string, size: keyof PaddlePhoto) {
  return supabase?.storage.from(bucket).getPublicUrl(id + '/' + size).data.publicUrl;
}

function resize(image: HTMLImageElement, limit: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This device could not prepare the photo.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Browsers without WebP encoding fall back to lossless PNG.
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    canvas.width = canvas.height = 0;
    if (!blob || blob.size > 5 * 1024 * 1024) {
      reject(new Error('Could not prepare a photo under 5 MB. Try a smaller image.'));
    } else resolve(blob);
  }, 'image/webp', quality));
}

export async function preparePaddlePhoto(file: File): Promise<PaddlePhoto> {
  if (!types.includes(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error('Choose a JPG, PNG or WebP photo up to 20 MB.');
  }
  const image = new Image();
  const url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode().catch(() => { throw new Error('This photo could not be opened. Choose another image.'); });
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    // Preserve small, simple WebP images without extended metadata. Re-encode
    // camera photos to remove location metadata, preserving orientation and alpha.
    const header = String.fromCharCode(...new Uint8Array(await file.slice(0, 16).arrayBuffer()));
    const keep = longest <= 2000 && file.size <= 1024 * 1024 && file.type === 'image/webp'
      && /^RIFF[\s\S]{4}WEBPVP8[ L]$/.test(header);
    const detail = keep ? file : await resize(image, 2000, 0.94);
    const thumb = longest <= 640 ? detail : await resize(image, 640, 0.9);
    return { detail, thumb };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Cleanup is best effort. Storage RLS protects any pair still in use, even
// if the client lost the response to an otherwise successful save.
export async function removePaddlePhoto(id: string) {
  if (!supabase) return;
  try {
    const { error } = await supabase.storage.from(bucket).remove([id + '/detail', id + '/thumb']);
    if (error) console.warn('Unused paddle photo cleanup failed.', error.message);
  } catch {
    console.warn('Unused paddle photo cleanup failed.');
  }
}

export async function uploadPaddlePhoto(photo: PaddlePhoto) {
  if (!supabase) throw new Error('Storage is unavailable.');
  const id = crypto.randomUUID();
  try {
    for (const size of ['detail', 'thumb'] as const) {
      const { error } = await supabase.storage.from(bucket).upload(id + '/' + size, photo[size], {
        contentType: photo[size].type, cacheControl: '31536000',
      });
      if (error) throw new Error('Photo upload failed. ' + error.message);
    }
    return id;
  } catch (err) {
    await removePaddlePhoto(id);
    throw err;
  }
}
