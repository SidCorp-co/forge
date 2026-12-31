// The one-time code and CSRF parts of a sign-in; judge-login reads the same keys (ISS-2402 c14).

import { createHmac } from 'node:crypto';

const STEP_SECONDS = 30;
const SEED_MIN_BYTES = 10;
const NAME = /^[A-Za-z0-9._-]{1,64}$/;

export interface SecondFactor {
  totp?: { seed: Buffer; field?: string };
  csrf?: { route: string; cookie: string; header: string };
  /** A token the sign-in's own answer carries, sent back in `header` (ISS-2402 c17). */
  answered?: { header: string; tokenPath: string };
}

function base32(text: string): Buffer | null {
  const out: number[] = [];
  let bits = 0;
  let held = 0;
  for (const c of text.replace(/[ =]/g, '').toUpperCase()) {
    const v = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);
    if (v < 0) return null;
    held = ((held << 5) | v) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((held >> bits) & 0xff);
    }
  }
  return out.length >= SEED_MIN_BYTES ? Buffer.from(out) : null;
}

export function totpAt(seed: Buffer, unix: number): string {
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(unix / STEP_SECONDS)));
  const mac = createHmac('sha1', seed).update(step).digest();
  const off = mac.readUInt8(19) & 0x0f;
  return String((mac.readUInt32BE(off) & 0x7fff_ffff) % 1_000_000).padStart(6, '0');
}

const holdsTotp = (v: unknown): boolean =>
  v === '$totp' || (v !== null && typeof v === 'object' && Object.values(v).some(holdsTotp));

const nameOf = (v: unknown) => (typeof v === 'string' && NAME.test(v) ? v : null);

function csrfOf(v: unknown): SecondFactor['csrf'] | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => !['route', 'cookie', 'header'].includes(k))) return null;
  const route = typeof o.route === 'string' ? o.route : '';
  const cookie = nameOf(o.cookie);
  const header = nameOf(o.header);
  if (!route.startsWith('/') || route.startsWith('//') || !cookie || !header) return null;
  return { route, cookie, header };
}

function answeredOf(v: unknown): SecondFactor['answered'] | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const { header, tokenPath, ...rest } = v as Record<string, unknown>;
  const name = nameOf(header);
  const path = typeof tokenPath === 'string' && /^(\/[^/\s]+)+$/.test(tokenPath) ? tokenPath : null;
  if (!name || !path || path.length > 256 || Object.keys(rest).length > 0) return null;
  return { header: name, tokenPath: path };
}

export function parseSecondFactor(
  o: Record<string, unknown>,
): { second: SecondFactor } | { why: string } {
  const second: SecondFactor = {};
  const body = o.loginBody;
  const inBody = holdsTotp(body);
  if (o.totpSeed === undefined) {
    if (o.totpField !== undefined || inBody) {
      return {
        why: '`totpField` or a `$totp` leaf names a one-time code, and the secret holds no `totpSeed` to make it from',
      };
    }
  } else {
    const seed = typeof o.totpSeed === 'string' ? base32(o.totpSeed) : null;
    if (!seed)
      return { why: "`totpSeed` is the authenticator's base32 seed, 16 characters or more" };
    const field = nameOf(o.totpField);
    if (o.totpField !== undefined && !field) {
      return { why: '`totpField` is the body field the one-time code is sent in' };
    }
    if (body !== undefined && (field || !inBody)) {
      return {
        why: 'with a `loginBody`, the one-time code goes where a leaf is exactly `$totp`, and no `totpField` is named',
      };
    }
    if (body === undefined && !field) {
      return {
        why: 'the secret names a `totpSeed` and no `totpField`, the body field the sign-in route reads the code in',
      };
    }
    second.totp = { seed, ...(field && { field }) };
  }
  const answered = o.csrf === undefined ? null : answeredOf(o.csrf);
  if (answered) second.answered = answered;
  if (o.csrf !== undefined && !answered) {
    const csrf = csrfOf(o.csrf);
    if (!csrf) {
      return {
        why: '`csrf` is {"route": "/path", "cookie": "<name>", "header": "<name>"}: the path that sets the CSRF cookie, the cookie, and the header that echoes it; or {"header": "<name>", "tokenPath": "/pointer"}: the header that sends the token the sign-in\'s answer carries at that pointer',
      };
    }
    second.csrf = csrf;
  }
  return { second };
}
