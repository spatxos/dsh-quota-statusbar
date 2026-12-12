/**
 * Read-only ZCode credential decryptor (supports enc:v1 and enc:v2 envelopes).
 *
 * Compatible with ZCode desktop's `~/.zcode/v2/credentials.json` so users who
 * signed into ZCode (GLM Coding Plan / Z.ai / ZCode Start Plan) get zero-config
 * quota visibility inside DSH even without duplicating an API key.
 *
 * Security boundaries:
 *  - Read-only on `~/.zcode/v2/` (never modifies ZCode files or keychains).
 *  - Decrypted tokens stay in memory strictly for outbound official quota requests
 *    and are NEVER written to logs, settings, snapshots, or HTTP responses.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);

const ENC_V1_PREFIX = 'enc:v1:';
const ENC_V2_PREFIX = 'enc:v2:';
const V2_KEYRING_SERVICE = 'ZCode Credential Encryption';
const V2_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

const ALT_CRED_KEYS = {
  bigmodel: [{ key: 'oauth:linked_bigmodel', field: 'accessToken' }],
  zai: [{ key: 'oauth:zai_cn:access_token', field: null }],
};

function keyIdOf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').slice(0, 24);
}

function deriveV1CipherKey(env = process.env) {
  const configured = env.ZCODE_CREDENTIAL_SECRET;
  let secret;
  if (configured && configured.trim()) {
    secret = configured.trim();
  } else {
    let username = env.USER || env.USERNAME || '';
    try { username = os.userInfo().username || username; } catch {}
    secret = `zcode-credential-fallback:${os.platform()}:${os.homedir()}:${username}`;
  }
  return crypto.createHash('sha256').update(secret).digest();
}

function decryptV1(value, key) {
  if (typeof value !== 'string') return null;
  if (!value.startsWith(ENC_V1_PREFIX)) return value;
  const parts = value.slice(ENC_V1_PREFIX.length).split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts[2] === undefined) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ct = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function openV2Seal(seal, key) {
  const parts = seal.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts[2] === undefined) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ct = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function candidateZcodeResourcesDirs(env = process.env) {
  const dirs = [];
  if (env.ZCODE_RESOURCES_DIR) dirs.push(env.ZCODE_RESOURCES_DIR);
  if (process.platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || '';
    const programFiles = env.ProgramFiles || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    dirs.push(
      path.join(programFiles, 'ZCode', 'resources'),
      path.join(programFilesX86, 'ZCode', 'resources'),
      localAppData ? path.join(localAppData, 'Programs', 'ZCode', 'resources') : '',
      localAppData ? path.join(localAppData, 'ZCode', 'resources') : '',
      'D:\\Program Files\\ZCode\\resources',
    );
  } else if (process.platform === 'darwin') {
    dirs.push(
      '/Applications/ZCode.app/Contents/Resources',
      path.join(os.homedir(), 'Applications', 'ZCode.app', 'Contents', 'Resources'),
    );
  } else {
    dirs.push(
      '/opt/ZCode/resources',
      '/usr/lib/zcode/resources',
      path.join(os.homedir(), '.local', 'share', 'zcode', 'resources'),
    );
  }
  return [...new Set(dirs.filter(Boolean))];
}

function loadZcodeKeyring(env = process.env) {
  for (const dir of candidateZcodeResourcesDirs(env)) {
    const scopeDir = path.join(dir, 'app.asar.unpacked', 'node_modules', '@napi-rs');
    try {
      const entries = fs.readdirSync(scopeDir);
      for (const name of entries) {
        if (!/^keyring-/.test(name)) continue;
        const pkgDir = path.join(scopeDir, name);
        for (const file of fs.readdirSync(pkgDir)) {
          if (!file.endsWith('.node')) continue;
          try {
            const mod = requireCjs(path.join(pkgDir, file));
            if (mod && (mod.AsyncEntry || mod.Entry)) return mod;
          } catch {}
        }
      }
    } catch {}
  }
  return null;
}

function readManagedSecret(credsDir, env = process.env) {
  if (env.ZCODE_CREDENTIAL_SECRET && env.ZCODE_CREDENTIAL_SECRET_FILE) return null;
  if (env.ZCODE_CREDENTIAL_SECRET) return env.ZCODE_CREDENTIAL_SECRET;
  if (env.ZCODE_CREDENTIAL_SECRET_FILE) {
    try {
      const text = fs.readFileSync(env.ZCODE_CREDENTIAL_SECRET_FILE, 'utf8');
      const len = Buffer.byteLength(text, 'utf8');
      return len >= 32 && len <= 4096 ? text : null;
    } catch {
      return null;
    }
  }
  try {
    const p = path.join(credsDir, 'credential-secret');
    const st = fs.statSync(p);
    if (st.isFile() && st.size >= 32 && st.size <= 4096) {
      return fs.readFileSync(p, 'utf8');
    }
  } catch {}
  return null;
}

export class ZCodeCredentialReader {
  constructor({ env = process.env, credsPath } = {}) {
    this.env = env;
    this.credsPath = credsPath || path.join(os.homedir(), '.zcode', 'v2', 'credentials.json');
    this.credsDir = path.dirname(this.credsPath);
    this.v2Cache = null;
    this.v2FailedAt = 0;
    this.keyringMod = undefined;
    this.lastError = '';
  }

  resetCooldown() {
    this.v2FailedAt = 0;
  }

  async ensureV2Key(force = false) {
    if (this.v2Cache && !force) return this.v2Cache;
    if (!force && this.v2FailedAt && Date.now() - this.v2FailedAt < 60_000) {
      return this.v2Cache;
    }
    this.lastError = '';
    const managed = readManagedSecret(this.credsDir, this.env);
    if (managed !== null) {
      const key = crypto.createHash('sha256').update(managed).digest();
      this.v2Cache = { key, keyId: keyIdOf(key), source: 'env' };
      this.v2FailedAt = 0;
      return this.v2Cache;
    }

    if (this.keyringMod === undefined || (force && !this.keyringMod)) {
      this.keyringMod = loadZcodeKeyring(this.env);
    }
    if (!this.keyringMod) {
      this.lastError = 'zcode_keyring_unavailable';
      this.v2FailedAt = Date.now();
      return this.v2Cache;
    }

    try {
      const EntryCtor = this.keyringMod.AsyncEntry || this.keyringMod.Entry;
      const account = crypto.createHash('sha256').update(String(this.credsPath)).digest('hex');
      const secret = await new EntryCtor(V2_KEYRING_SERVICE, account, {
        linux: { store: 'secret-service' },
      }).getPassword();
      if (typeof secret !== 'string' || !V2_KEY_RE.test(secret)) {
        this.lastError = 'zcode_key_invalid';
        this.v2FailedAt = Date.now();
        return this.v2Cache;
      }
      const key = Buffer.from(secret, 'base64url');
      if (key.length !== 32) {
        this.lastError = 'zcode_key_length_invalid';
        this.v2FailedAt = Date.now();
        return this.v2Cache;
      }
      this.v2Cache = { key, keyId: keyIdOf(key), source: 'os' };
      this.v2FailedAt = 0;
      return this.v2Cache;
    } catch {
      this.lastError = 'zcode_keychain_read_failed';
      this.v2FailedAt = Date.now();
      return this.v2Cache;
    }
  }

  async decryptEnvelope(enc, force = false) {
    if (typeof enc !== 'string' || !enc) return null;
    if (!enc.startsWith(ENC_V2_PREFIX)) {
      return decryptV1(enc, deriveV1CipherKey(this.env));
    }
    const parts = enc.slice(ENC_V2_PREFIX.length).split(':');
    if (parts.length !== 3 || !/^(os|env)$/.test(parts[0]) || !/^[a-f0-9]{24}$/.test(parts[1])) {
      return null;
    }
    let entry = await this.ensureV2Key(force);
    // Only force-reload when a cached key exists with mismatched source/keyId (key rotation);
    // never bypass the 60s failure cooldown when entry is null.
    if (entry && (entry.source !== parts[0] || entry.keyId !== parts[1]) && !force) {
      entry = await this.ensureV2Key(true);
    }
    if (!entry || entry.source !== parts[0] || entry.keyId !== parts[1]) return null;
    return openV2Seal(parts[2], entry.key);
  }

  readRawCredentials() {
    try {
      const txt = fs.readFileSync(this.credsPath, 'utf8');
      const parsed = JSON.parse(txt);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  readDeviceMid() {
    for (const file of ['telemetry-state.json', 'onboarding-record.json']) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.credsDir, file), 'utf8'));
        if (parsed && typeof parsed.deviceMid === 'string' && parsed.deviceMid.trim()) {
          return parsed.deviceMid.trim();
        }
      } catch {}
    }
    return '';
  }

  hasCredentialsFile() {
    try {
      return fs.existsSync(this.credsPath);
    } catch {
      return false;
    }
  }

  /**
   * Resolve a decrypted token for BigModel / Z.ai from `~/.zcode/v2/credentials.json`.
   * @param {'bigmodel' | 'zai'} family
   * @param {boolean} force
   * @returns {Promise<{ token: string, fingerprint: string, source: string } | null>}
   */
  async resolveOAuthToken(family = 'bigmodel', force = false) {
    const raw = this.readRawCredentials();
    if (!raw) return null;
    const primaryKey = family === 'zai' ? 'oauth:zai:access_token' : 'oauth:bigmodel:access_token';
    let enc = typeof raw[primaryKey] === 'string' && raw[primaryKey] ? raw[primaryKey] : null;
    let field = null;
    if (!enc) {
      for (const alt of ALT_CRED_KEYS[family] || []) {
        if (typeof raw[alt.key] === 'string' && raw[alt.key]) {
          enc = raw[alt.key];
          field = alt.field;
          break;
        }
      }
    }
    if (!enc) return null;
    let decrypted = await this.decryptEnvelope(enc, force);
    if (!decrypted) return null;
    if (field) {
      try {
        const obj = JSON.parse(decrypted);
        decrypted = typeof obj?.[field] === 'string' && obj[field] ? obj[field] : null;
      } catch {
        decrypted = null;
      }
    }
    if (!decrypted) return null;
    const fp = crypto.createHash('sha256').update(enc).digest('hex').slice(0, 16);
    return { token: decrypted.trim(), fingerprint: `zcode:${family}:${fp}`, source: 'zcode-oauth' };
  }

  async resolveStartPlanJwt(force = false) {
    const raw = this.readRawCredentials();
    if (!raw || typeof raw.zcodejwttoken !== 'string' || !raw.zcodejwttoken) return null;
    const decrypted = await this.decryptEnvelope(raw.zcodejwttoken, force);
    if (!decrypted) return null;
    const fp = crypto.createHash('sha256').update(raw.zcodejwttoken).digest('hex').slice(0, 16);
    return {
      token: decrypted.trim(),
      deviceMid: this.readDeviceMid(),
      fingerprint: `zcode:jwt:${fp}`,
      source: 'zcode-start-jwt',
    };
  }
}
