import { supabase } from './supabase';

// Files attached to an employee request are uploaded to storage, and the form data keeps
// only their metadata (JSON-safe). One field can hold several files.
export interface RequestAttachment {
  id: string;
  name: string;
  url: string;
  size: number;
  type?: string;
  path: string;
}

const BUCKET = 'documents';

// Some mobile pickers (camera, cloud drives, in-app browsers) hand back Blob-like objects
// that fail `instanceof File`; accept anything Blob-shaped with a name.
const isFile = (value: unknown): value is File =>
  (typeof File !== 'undefined' && value instanceof File) ||
  (typeof Blob !== 'undefined' && value instanceof Blob && typeof (value as File).name === 'string');

const extFor = (file: File): string => {
  const name = file.name || '';
  if (name.includes('.')) return (name.split('.').pop() || 'bin').toLowerCase();
  const sub = (file.type || '').split('/')[1];
  return sub ? sub.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin' : 'bin';
};

export const uploadRequestAttachments = async (
  formData: Record<string, any>,
  employeeId: string
): Promise<Record<string, any>> => {
  const result: Record<string, any> = { ...formData };

  for (const [key, value] of Object.entries(formData)) {
    const items = Array.isArray(value) ? value : [value];
    const files = items.filter(isFile);
    if (files.length === 0) continue;

    const uploaded: RequestAttachment[] = [];
    for (const file of files) {
      const ext = extFor(file);
      const path = `employee-requests/${employeeId}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;

      const { error } = await supabase.storage
        .from(BUCKET)
        .upload(path, file, { cacheControl: '3600', upsert: false, contentType: file.type || undefined });
      if (error) {
        throw new Error(`Could not upload ${file.name}: ${error.message}`);
      }

      const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
      uploaded.push({ id: path, name: file.name, url: data.publicUrl, size: file.size, type: file.type, path });
    }
    result[key] = uploaded;
  }

  return result;
};

// Pulls attachment metadata out of a saved request's form data, for display.
export const extractAttachments = (formData: Record<string, any> | null | undefined) => {
  if (!formData) return [];
  return Object.values(formData)
    .flatMap(value => (Array.isArray(value) ? value : []))
    .filter((item: any) => item && typeof item === 'object' && typeof item.url === 'string' && typeof item.name === 'string')
    .map((item: any) => ({ id: String(item.id ?? item.path ?? item.url), name: item.name, url: item.url, size: Number(item.size) || 0 }));
};
