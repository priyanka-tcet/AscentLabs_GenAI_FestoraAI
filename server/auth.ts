import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import type { Request } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SESSION_ID_REGEX = /^[a-f0-9-]{16,64}$/i;
const SAFE_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

let cachedAuth: Auth | null = null;
let initializedProjectId: string | null = null;

function readFirebaseProjectId(): string | null {
  if (initializedProjectId) return initializedProjectId;
  try {
    const configPath = path.resolve(__dirname, '..', 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: unknown };
    if (
      typeof raw.projectId === 'string' &&
      raw.projectId.trim() &&
      raw.projectId !== 'remixed-project-id'
    ) {
      initializedProjectId = raw.projectId.trim();
      return initializedProjectId;
    }
  } catch {
    // Ignore config parse failure; token verification will fail closed
  }
  return null;
}

function getFirebaseAdminAuth(): Auth | null {
  if (cachedAuth) return cachedAuth;
  const projectId = readFirebaseProjectId();
  if (!projectId) return null;

  // Verifying ID tokens with verifyIdToken() requires NO IAM permissions and works on all projects
  const app = getApps().length > 0 ? getApp() : initializeApp({ projectId });
  cachedAuth = getAuth(app);
  return cachedAuth;
}

export type CallerIdentity =
  | {
      ok: true;
      mode: 'user';
      uid: string;
      emailVerified: boolean;
      bucketKey: string;
    }
  | {
      ok: true;
      mode: 'guest';
      sessionId: string;
      bucketKey: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 403;
      error: string;
    };

/**
 * Resolves the caller strictly from a verified Firebase ID token (for Google users)
 * or an ephemeral guest session ID header. Never trusts client-supplied user IDs.
 * If an Authorization header is present and invalid, fails closed with 401.
 */
export async function resolveCallerIdentity(req: Request): Promise<CallerIdentity> {
  const authHeader = req.header('authorization')?.trim();

  if (authHeader) {
    if (!authHeader.startsWith('Bearer ')) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid authorization header format.',
      };
    }

    const token = authHeader.slice(7).trim();
    if (!token || token.length > 4096) {
      return {
        ok: false,
        status: 401,
        error: 'Invalid or missing authentication token.',
      };
    }

    const adminAuth = getFirebaseAdminAuth();
    if (!adminAuth) {
      return {
        ok: false,
        status: 401,
        error: 'Authentication verification is unavailable right now.',
      };
    }

    try {
      const decoded = await adminAuth.verifyIdToken(token);
      if (!decoded?.uid || !SAFE_UID_REGEX.test(decoded.uid)) {
        return {
          ok: false,
          status: 401,
          error: 'Authentication token contained an invalid user identifier.',
        };
      }
      if (decoded.email_verified !== true) {
        return {
          ok: false,
          status: 403,
          error: 'Please use a verified Google account to access saved documents.',
        };
      }
      return {
        ok: true,
        mode: 'user',
        uid: decoded.uid,
        emailVerified: true,
        bucketKey: `u:${decoded.uid}`,
      };
    } catch {
      // Never log raw tokens or email addresses
      return {
        ok: false,
        status: 401,
        error: 'Your sign-in session has expired or is invalid. Please sign in again.',
      };
    }
  }

  // Guest fallback ONLY when no Authorization header was sent
  const guestSession = req.header('x-festora-session')?.trim();
  if (!guestSession || !SESSION_ID_REGEX.test(guestSession)) {
    return {
      ok: false,
      status: 400,
      error: 'Missing or invalid session identifier.',
    };
  }

  const normalized = guestSession.toLowerCase();
  return {
    ok: true,
    mode: 'guest',
    sessionId: normalized,
    bucketKey: `g:${normalized}`,
  };
}
