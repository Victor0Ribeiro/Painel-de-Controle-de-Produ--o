import { DRAWING_FILE_TYPES, MAX_DRAWING_BYTES } from './domain/drawings.ts';
import { DRAWINGS_BUCKET, SupabaseStorage } from './storage.ts';

/**
 * Creates the private "drawings" bucket in Supabase Storage (once):
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npm run storage:setup
 */
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (Supabase → Project Settings → API).');
  process.exit(1);
}

const result = await new SupabaseStorage(url, key).ensureBucket(MAX_DRAWING_BYTES, Object.keys(DRAWING_FILE_TYPES));
console.log(result === 'created' ? `Bucket "${DRAWINGS_BUCKET}" criado (privado).` : `Bucket "${DRAWINGS_BUCKET}" já existe.`);
