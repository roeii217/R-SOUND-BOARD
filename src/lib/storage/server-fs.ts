import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Returns a writable directory for uploaded sound files.
 * Uses `public/uploads` locally and automatically falls back to `/tmp/echoboard-uploads`
 * on serverless platforms like Vercel where the deployment bundle is read-only.
 */
export function getUploadsDir(): string {
  const localDir = path.join(process.cwd(), 'public', 'uploads');
  if (!process.env.VERCEL) {
    try {
      if (!fs.existsSync(localDir)) {
        fs.mkdirSync(localDir, { recursive: true });
      }
      return localDir;
    } catch {
      // Fall back to os.tmpdir() on read-only filesystem
    }
  }

  const tmpDir = path.join(os.tmpdir(), 'echoboard-uploads');
  if (!fs.existsSync(tmpDir)) {
    fs.mkdirSync(tmpDir, { recursive: true });
  }
  return tmpDir;
}

export function getRoomStorageDir(): string {
  const dir = path.join(getUploadsDir(), 'rooms');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function resolveUploadFile(safeName: string): string | null {
  const candidates = [
    path.join(process.cwd(), 'public', 'uploads', safeName),
    path.join(os.tmpdir(), 'echoboard-uploads', safeName),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}
