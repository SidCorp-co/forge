import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { assertNotAgent } from '../credentials/agent-account.js';
import { setAuthCookie, setRefreshCookie } from '../credentials/cookie.js';
import { signUserToken } from '../credentials/jwt.js';
import { RULES } from '../lib/rate-limits.js';
import { consumeRateLimit, rateLimit } from '../middleware/rate-limit.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresPublic } from '../permissions/index.js';
import { getDummyPasswordHash, verifyPassword } from './password.js';
import { userByEmail } from './read.js';
import { loginSchema } from './request-schemas.js';
import { openRefreshToken } from './service.js';

export const loginRoutes = new Hono();

// The bucket per address is keyed by a header a client can write, so each account also holds its
// own, spent whoever asks: the password of one address is guessed a bounded number of times (ISS-2237).
const ACCOUNT_ATTEMPTS = { max: 20, windowMs: 15 * 60_000 } as const;

loginRoutes.use(
  '/local',
  rateLimit(() => RULES.authLocal, { name: 'authLocal' }),
);

loginRoutes.post(
  '/local',
  requiresPublic(
    'a caller with no session signs in; the email and password in the body are the whole key',
  ),
  zValidator('json', loginSchema, invalid('Invalid login input')),
  async (c) => {
    const { email, password } = c.req.valid('json');

    const spent = await consumeRateLimit(
      `authLocalAccount:${email}`,
      ACCOUNT_ATTEMPTS.max,
      ACCOUNT_ATTEMPTS.windowMs,
    );
    if (!spent.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(spent.resetMs / 1000));
      c.header('Retry-After', String(retryAfterSeconds));
      throw new HTTPException(429, {
        message: 'rate limit exceeded',
        cause: { code: 'RATE_LIMITED', details: { retryAfterSeconds } },
      });
    }

    const invalidCredentials = () =>
      new HTTPException(401, {
        message: 'invalid credentials',
        cause: { code: 'INVALID_CREDENTIALS' },
      });

    const user = await userByEmail(email);
    if (!user) {
      // Equalize timing with the wrong-password path by running a verify
      // against a dummy hash before throwing.
      await verifyPassword(password, await getDummyPasswordHash());
      throw invalidCredentials();
    }

    // OAuth-only users have no local password (passwordHash is NULL since
    // 0037). Run a dummy verify for timing parity, then refuse — they have
    // to come back through their OAuth provider.
    if (!user.passwordHash) {
      await verifyPassword(password, await getDummyPasswordHash());
      throw invalidCredentials();
    }
    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) throw invalidCredentials();

    assertNotAgent(user.kind, user.id);

    const token = await signUserToken(user.id);
    const { raw: refreshToken } = await openRefreshToken(user.id);
    // JWT cookie for browser cookie auth; refresh token rides its own
    // narrow-scoped httpOnly cookie (/api/auth) so JS never sees it.
    setAuthCookie(c, token);
    setRefreshCookie(c, refreshToken);

    return c.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerifiedAt !== null,
      },
      emailVerificationRequired: user.emailVerifiedAt === null,
    });
  },
);
