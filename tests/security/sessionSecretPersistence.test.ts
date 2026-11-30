import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  configureSessionSecretPersistence,
  getSessionSecret,
  getSessionSecretPersistenceStatus,
  getSessionSecretStatus,
  resetSessionSecretsForTests,
  revokeSessionSecret,
  setSessionSecret,
} from '../../server/ai/sessionSecrets';
import { createSessionSecretPersistenceFromEnv } from '../../server/ai/sessionSecretPersistence';

const roots: string[] = [];
afterEach(() => {
  resetSessionSecretsForTests();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tkc-session-secrets-'));
  roots.push(root);
  const file = path.join(root, 'secure-credentials', 'session-secrets.enc');
  const key = crypto.randomBytes(32).toString('hex');
  return { root, file, key };
}

function adapterFor(root: string, file: string, key: string) {
  return createSessionSecretPersistenceFromEnv({
    TKC_DESKTOP_USER_DATA: root,
    TKC_SESSION_SECRET_STORE: file,
    TKC_SESSION_SECRET_KEY: key,
  });
}

describe('desktop encrypted BYOK persistence', () => {
  it('stores ciphertext only and restores the exact provider key after a complete server restart', () => {
    const { root, file, key } = fixture();
    configureSessionSecretPersistence(adapterFor(root, file, key));
    const secret = 'sk-or-v1-test-secret-not-real';
    const status = setSessionSecret('openrouter', secret);
    expect(status.storageScope).toBe('desktop_persistent');
    expect(status.expiresAt).toBeUndefined();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain(secret);
    expect(raw).not.toContain(Buffer.from(secret).toString('base64'));

    // Simulate a new server process: clear memory, reload the encrypted file.
    resetSessionSecretsForTests();
    configureSessionSecretPersistence(adapterFor(root, file, key));
    expect(getSessionSecret('openrouter')).toBe(secret);
    expect(getSessionSecretStatus('openrouter')).toMatchObject({
      storageScope: 'desktop_persistent',
      configured: true,
    });
    expect(getSessionSecretPersistenceStatus()).toMatchObject({ enabled: true, error: null });
  });

  it('makes explicit Forget durable and does not resurrect the key', () => {
    const { root, file, key } = fixture();
    configureSessionSecretPersistence(adapterFor(root, file, key));
    setSessionSecret('openrouter', 'sk-or-v1-forget-me');
    revokeSessionSecret('openrouter');
    expect(getSessionSecret('openrouter')).toBeUndefined();
    resetSessionSecretsForTests();
    configureSessionSecretPersistence(adapterFor(root, file, key));
    expect(getSessionSecret('openrouter')).toBeUndefined();
    expect(getSessionSecretStatus('openrouter').configured).toBe(false);
  });

  it('fails closed when the encrypted store is corrupted', () => {
    const { root, file, key } = fixture();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, 'corrupt-not-ciphertext', { mode: 0o600 });
    configureSessionSecretPersistence(adapterFor(root, file, key));
    expect(getSessionSecretPersistenceStatus().enabled).toBe(false);
    expect(getSessionSecretPersistenceStatus().error).toMatch(/could not be loaded/i);
    expect(getSessionSecret('openrouter')).toBeUndefined();
  });

  it('rejects a key file outside the app user-data root and never writes plaintext', () => {
    const { root, key } = fixture();
    const outside = path.join(os.tmpdir(), `tkc-outside-${Date.now()}.enc`);
    expect(adapterFor(root, outside, key)).toBeNull();
    expect(fs.existsSync(outside)).toBe(false);
  });
});
