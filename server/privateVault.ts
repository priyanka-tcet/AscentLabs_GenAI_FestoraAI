import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Strictly outside dist/ and public/; never served via express.static
const VAULT_ROOT = path.resolve(__dirname, '..', 'private_vault');

const SAFE_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function resolveUserDir(uid: string): string {
  if (!SAFE_UID_REGEX.test(uid)) {
    throw new Error('INVALID_OWNER_ID');
  }
  const userDir = path.resolve(VAULT_ROOT, uid);
  if (!userDir.startsWith(VAULT_ROOT + path.sep)) {
    throw new Error('PATH_CONFINEMENT_VIOLATION');
  }
  return userDir;
}

function resolvePdfPath(uid: string, docId: string): string {
  if (!SAFE_DOC_ID_REGEX.test(docId)) {
    throw new Error('INVALID_DOCUMENT_ID');
  }
  const userDir = resolveUserDir(uid);
  const filePath = path.resolve(userDir, `${docId}.pdf`);
  if (!filePath.startsWith(userDir + path.sep)) {
    throw new Error('PATH_CONFINEMENT_VIOLATION');
  }
  return filePath;
}

export async function savePrivatePdf(
  uid: string,
  docId: string,
  buffer: Buffer
): Promise<void> {
  const userDir = resolveUserDir(uid);
  const filePath = resolvePdfPath(uid, docId);
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;

  await fs.mkdir(userDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(tmpPath, buffer, { mode: 0o600 });
  await fs.rename(tmpPath, filePath);
}

export async function readPrivatePdf(
  uid: string,
  docId: string
): Promise<Buffer | null> {
  try {
    const filePath = resolvePdfPath(uid, docId);
    return await fs.readFile(filePath);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') return null;
    throw err;
  }
}

export async function hasPrivatePdf(uid: string, docId: string): Promise<boolean> {
  try {
    const filePath = resolvePdfPath(uid, docId);
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export async function deletePrivatePdf(uid: string, docId: string): Promise<void> {
  try {
    const filePath = resolvePdfPath(uid, docId);
    await fs.unlink(filePath);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code !== 'ENOENT') {
      throw err;
    }
  }
}

export async function listPrivatePdfIds(uid: string): Promise<Set<string>> {
  try {
    const userDir = resolveUserDir(uid);
    const entries = await fs.readdir(userDir);
    const ids = new Set<string>();
    for (const entry of entries) {
      if (entry.endsWith('.pdf')) {
        const base = entry.slice(0, -4);
        if (SAFE_DOC_ID_REGEX.test(base)) {
          ids.add(base);
        }
      }
    }
    return ids;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'ENOENT') return new Set();
    throw err;
  }
}
