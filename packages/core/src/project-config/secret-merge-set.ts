import {
  ACCOUNT_FIELD_KEY,
  accountFieldRefusal,
  GRAPHQL_SET,
  loginAuthRefusal,
  loginBodyRefusal,
  loginRouteRefusal,
  SIGN_IN_KEYS,
  STORAGE_KEYS,
  signInOriginRefusal,
  storageKeyRefusal,
  storageOriginRefusal,
  storageRefusal,
  tokenPathRefusal,
} from './actor-sign-in.js';
import { type ApiRefusal, pointer } from './documents.js';

/** The keys `PATCH …/variables/:variable` may set on a stored secret, and each one's check. */
export const MERGEABLE_SECRET_KEYS = [
  'loginRoute',
  ...SIGN_IN_KEYS,
  ...STORAGE_KEYS,
  ACCOUNT_FIELD_KEY,
] as const;

const MERGE_CHECKS: Record<
  (typeof MERGEABLE_SECRET_KEYS)[number],
  { code: ApiRefusal['code']; why: (v: unknown) => string | null }
> = {
  loginRoute: {
    code: 'SECRET_LOGIN_ROUTE_INVALID',
    why: (v) =>
      typeof v === 'string'
        ? loginRouteRefusal(v)
        : '`loginRoute` is a string, `[POST ]<https URL | /path>`',
  },
  loginBody: { code: 'SECRET_LOGIN_BODY_INVALID', why: loginBodyRefusal },
  tokenPath: { code: 'SECRET_TOKEN_PATH_INVALID', why: tokenPathRefusal },
  signInOrigin: { code: 'SECRET_SIGN_IN_ORIGIN_INVALID', why: signInOriginRefusal },
  loginAuth: { code: 'SECRET_LOGIN_AUTH_INVALID', why: loginAuthRefusal },
  storageKey: { code: 'SECRET_STORAGE_INVALID', why: storageKeyRefusal },
  storage: { code: 'SECRET_STORAGE_INVALID', why: storageRefusal },
  storageOrigin: { code: 'SECRET_STORAGE_INVALID', why: storageOriginRefusal },
  accountField: { code: 'SECRET_ACCOUNT_FIELD_INVALID', why: accountFieldRefusal },
};

export function mergeSetRefusals(set: Record<string, unknown>): ApiRefusal[] {
  const keys = Object.keys(set).sort();
  const allowed = MERGEABLE_SECRET_KEYS.map((k) => `\`${k}\``).join(', ');
  if (keys.length === 0) {
    return [
      {
        code: 'SECRET_MERGE_EMPTY',
        path: '/set',
        detail: `\`set\` names no key; it takes ${allowed}`,
      },
    ];
  }
  return keys.flatMap((key): ApiRefusal[] => {
    if (!(MERGEABLE_SECRET_KEYS as readonly string[]).includes(key)) {
      return [
        {
          code: 'SECRET_MERGE_KEY_UNKNOWN',
          path: pointer(['set', key]),
          detail: `\`${key}\` is not a key a merge sets; it sets ${allowed} alone, and any other change is a PUT of the whole value. A GraphQL sign-in is set as ${GRAPHQL_SET}`,
        },
      ];
    }
    const check = MERGE_CHECKS[key as (typeof MERGEABLE_SECRET_KEYS)[number]];
    const why = check.why(set[key]);
    return why === null ? [] : [{ code: check.code, path: pointer(['set', key]), detail: why }];
  });
}
