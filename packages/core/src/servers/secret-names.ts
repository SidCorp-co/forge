import { SERVER_SETTING_WORDS, serverNameWords } from '@forge/contracts/servers';

// Which variable names hold a credential, read by the words of the name (BC-8).

/** A word that says the variable IS a credential, wherever it stands in the name (`DB_PASSWORD`, `PASSWORD_HASH`). */
const SECRET_WORDS: ReadonlySet<string> = new Set([
  'PASSWORD',
  'PASSWD',
  'PASSPHRASE',
  'SECRET',
  'SECRETS',
  'TOKEN',
  'TOKENS',
  'CREDENTIAL',
  'CREDENTIALS',
  'PEPPER',
  'AUTHORIZATION',
  'APIKEY',
  'PRIVATEKEY',
  'SECRETKEY',
  'ACCESSKEY',
  'SIGNINGKEY',
  'AUTHTOKEN',
  'APPKEY',
]);
/** A secret word run into another (`PGPASSWORD`, `CSRFTOKEN`): the word ends it. */
const GLUED_SECRET = /(?:PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN)S?$/;
/** Words that say a literal is a credential only as the LAST word (`DB_PASS`); `PASS_THROUGH` is not one. */
const SECRET_LAST_WORDS: ReadonlySet<string> = new Set(['AUTH']);
const SECRET_LAST_WORDS_FOR_LITERALS: ReadonlySet<string> = new Set(['PASS', 'PWD', 'PW']);
/** A word that says the variable holds NO credential (`LIBPQ_NO_PW`): a short form after one is no secret. */
const NEGATING_WORDS: ReadonlySet<string> = new Set(['NO', 'NOT', 'WITHOUT']);
/** `<qualifier>_KEY` holds a key: `API_KEY`, `JWT_SIGNING_KEY`; a bare `CACHE_KEY` or `SORT_KEY` does not. */
const KEY_QUALIFIERS: ReadonlySet<string> = new Set([
  'API',
  'PRIVATE',
  'SIGNING',
  'ENCRYPTION',
  'DECRYPTION',
  'SECRET',
  'AUTH',
  'ACCESS',
  'MASTER',
  'JWT',
  'HMAC',
  'SESSION',
  'CRYPTO',
  'APP',
  'LICENSE',
  'WEBHOOK',
  'SERVICE',
  'SSH',
  'GPG',
  'TLS',
  'SSL',
]);
/**
 * Whether `name` says its value is a credential, read by the words of the name and never by a
 * substring: `DB_PASSWORD`, `API_KEY`, `JWT_SIGNING_KEY` are; `PASSWORD_MIN_LENGTH`,
 * `TOKEN_TTL_SECONDS`, `DB_SECRET_NAME`, `AUTHORS`, `CACHE_KEY` are not. `forLiteral` adds the short
 * forms (`DB_PASS`, `PWD`) that only a literal value makes a secret.
 */
export function isSecretParamName(name: string, forLiteral = false): boolean {
  const words = serverNameWords(name);
  const last = words[words.length - 1];
  if (last === undefined || SERVER_SETTING_WORDS.has(last)) return false;
  if (words.some((w) => SECRET_WORDS.has(w) || GLUED_SECRET.test(w))) return true;
  if (SECRET_LAST_WORDS.has(last)) return true;
  if (forLiteral && SECRET_LAST_WORDS_FOR_LITERALS.has(last))
    return !words.some((w) => NEGATING_WORDS.has(w));
  return last === 'KEY' && words.slice(0, -1).some((w) => KEY_QUALIFIERS.has(w));
}
