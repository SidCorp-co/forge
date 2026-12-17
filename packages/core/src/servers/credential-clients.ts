// The client table of BC-8: which command takes a password on which flag, and the few shapes a flag
// table cannot say. A new client is a new row here, never a new regex.

export const REFERENCE_VALUE = /^["']?\$/;
export const base = (w: string) => w.slice(w.lastIndexOf('/') + 1).toLowerCase();

export type Takes = 'glued' | 'next' | 'either' | 'user:pw' | 'user,pw' | 'user%pw' | 'header';
export interface ClientFlag {
  short?: string;
  long?: string;
  takes: Takes;
  /** the value must look like this to be a password (`pass:<x>` for openssl) */
  value?: RegExp;
}
export interface Client {
  words: readonly string[];
  /** variable-name words that say the value is this client's arguments (`MYSQL_OPTS`) */
  names: readonly string[];
  /** a subcommand that must follow the word (`docker login`) */
  needs?: string;
  rule: string;
  flags: readonly ClientFlag[];
  /** a bare `user/password@db` argument (the Oracle clients) */
  positional?: boolean;
  /** a password shape the flag table cannot say (`htpasswd -b file user pw`) */
  custom?: (word: string, args: readonly string[]) => boolean;
}

/** `htpasswd -b file user password` and `-nb user password`: the password is the last positional. */
function htpasswdBatch(_word: string, args: readonly string[]): boolean {
  const flags = args.filter((a) => /^-[A-Za-z]+$/.test(a));
  if (!flags.some((a) => a.includes('b'))) return false;
  const plain = args.filter((a) => !a.startsWith('-'));
  const need = flags.some((a) => a.includes('n')) ? 2 : 3;
  const last = plain[need - 1];
  return plain.length >= need && last !== undefined && !REFERENCE_VALUE.test(last);
}

/** `mysqladmin password <new>`: the new password is the word after `password`. */
function mysqladminPassword(word: string, args: readonly string[]): boolean {
  if (!/^mysqladmin$|^mariadb-admin$/.test(base(word))) return false;
  const at = args.indexOf('password');
  const next = at >= 0 ? args[at + 1] : undefined;
  return next !== undefined && !next.startsWith('-') && !REFERENCE_VALUE.test(next);
}

/**
 * A password given as a positional argument after a subcommand: `rabbitmqctl add_user <user> <pw>`.
 * One row per subcommand: the index of the password among the arguments that FOLLOW the subcommand.
 */
const POSITIONAL_PASSWORDS: Record<string, Record<string, number>> = {
  rabbitmqctl: { add_user: 1, change_password: 1, authenticate_user: 1 },
  net: { user: 1 },
};
function positionalPassword(word: string, args: readonly string[]): boolean {
  const subs = POSITIONAL_PASSWORDS[base(word)];
  if (!subs) return false;
  const plain = args.filter((a) => !a.startsWith('-'));
  const at = plain.findIndex((a) => a in subs);
  if (at < 0) return false;
  const value = plain[at + 1 + (subs[plain[at] as string] as number)];
  return value !== undefined && value !== '' && value !== '*' && !REFERENCE_VALUE.test(value);
}

/** A header that carries a credential: `Authorization`, `X-Api-Key`, `Cookie`, set to a literal (a `$REF` is a reference). */
const SECRET_HEADER_NAME =
  /^(?:proxy-)?authorization$|^x-[\w-]*(?:key|token|secret|auth|password|passwd)|api[-_]?key|^(?:set-)?cookie$/i;
export function secretHeader(value: string): boolean {
  const m = /^\s*([\w-]+)\s*:\s*(.*)$/.exec(value);
  if (!m || !SECRET_HEADER_NAME.test(m[1] as string)) return false;
  const rest = (m[2] as string).replace(/^(?:bearer|basic|token|digest)\s+/i, '').trim();
  return rest !== '' && !REFERENCE_VALUE.test(rest);
}

export const CLIENTS: readonly Client[] = [
  {
    words: [
      'mysql',
      'mysqldump',
      'mysqladmin',
      'mysqlshow',
      'mysqlimport',
      'mysqlcheck',
      'mysqlpump',
      'mariadb',
      'mariadb-dump',
      'mariadb-admin',
    ],
    names: ['mysql', 'mariadb'],
    rule: 'glued password flag',
    flags: [{ short: '-p', takes: 'glued' }],
    custom: mysqladminPassword,
  },
  {
    words: ['redis-cli'],
    names: ['redis'],
    rule: 'password flag of redis-cli',
    flags: [{ short: '-a', long: '--pass', takes: 'next' }],
  },
  {
    words: [
      'mongosh',
      'mongo',
      'mongodump',
      'mongorestore',
      'mongoexport',
      'mongoimport',
      'mongostat',
    ],
    names: ['mongo', 'mongosh'],
    rule: 'password flag of mongo',
    flags: [{ short: '-p', takes: 'either' }],
  },
  {
    words: ['docker', 'podman', 'nerdctl'],
    names: [],
    needs: 'login',
    rule: 'password flag of docker login',
    flags: [{ short: '-p', takes: 'either' }],
  },
  {
    words: ['sshpass'],
    names: ['sshpass'],
    rule: 'password flag of sshpass',
    flags: [{ short: '-p', takes: 'either' }],
  },
  {
    words: ['curl'],
    names: ['curl'],
    rule: 'credential argument of curl',
    flags: [
      { short: '-u', long: '--user', takes: 'user:pw' },
      { long: '--proxy-user', short: '-U', takes: 'user:pw' },
      { short: '-H', long: '--header', takes: 'header' },
    ],
  },
  {
    words: ['htpasswd'],
    names: ['htpasswd'],
    rule: 'password argument of htpasswd',
    flags: [],
    custom: htpasswdBatch,
  },
  {
    words: ['wget'],
    names: ['wget'],
    rule: 'password flag of wget',
    flags: [
      { long: '--http-password', takes: 'next' },
      { long: '--ftp-password', takes: 'next' },
      { long: '--proxy-password', takes: 'next' },
      { long: '--header', takes: 'header' },
    ],
  },
  {
    words: ['lftp'],
    names: ['lftp'],
    rule: 'user,password argument of lftp',
    flags: [{ short: '-u', takes: 'user,pw' }],
  },
  {
    words: ['smbclient'],
    names: ['smbclient'],
    rule: 'user%password argument of smbclient',
    flags: [{ short: '-U', long: '--user', takes: 'user%pw' }],
  },
  {
    words: ['ldapsearch', 'ldapmodify', 'ldapadd', 'ldapdelete', 'ldapwhoami'],
    names: ['ldap'],
    rule: 'password flag of ldap client',
    flags: [{ short: '-w', long: '--password', takes: 'next' }],
  },
  {
    words: ['openssl'],
    names: ['openssl'],
    rule: 'password flag of openssl',
    flags: [
      { long: '-passin', takes: 'next', value: /^pass:(?!\$)\S/ },
      { long: '-passout', takes: 'next', value: /^pass:(?!\$)\S/ },
      { long: '-pass', takes: 'next', value: /^pass:(?!\$)\S/ },
      { short: '-k', takes: 'next' },
    ],
  },
  {
    words: ['zip', 'unzip', 'zipcloak'],
    names: ['zip'],
    rule: 'password flag of zip',
    flags: [{ short: '-P', takes: 'either' }],
  },
  {
    words: ['7z', '7za', '7zr', '7zz'],
    names: ['7z'],
    rule: 'glued password flag of 7z',
    flags: [{ short: '-p', takes: 'glued' }],
  },
  {
    words: ['keytool'],
    names: ['keytool'],
    rule: 'password flag of keytool',
    flags: [
      '-storepass',
      '-keypass',
      '-srcstorepass',
      '-srckeypass',
      '-deststorepass',
      '-destkeypass',
    ].map((long) => ({ long, takes: 'next' as const })),
  },
  {
    words: ['sqlcmd', 'bcp'],
    names: ['sqlcmd'],
    rule: 'password flag of sqlcmd',
    flags: [{ short: '-P', takes: 'either' }],
  },
  {
    words: ['gpg', 'gpg2'],
    names: ['gpg'],
    rule: 'passphrase flag of gpg',
    flags: [{ long: '--passphrase', takes: 'next' }],
  },
  {
    words: ['ssh-keygen'],
    names: ['keygen'],
    rule: 'passphrase flag of ssh-keygen',
    flags: [
      { short: '-N', takes: 'either' },
      { short: '-P', takes: 'either' },
    ],
  },
  {
    words: ['influx'],
    names: ['influx'],
    rule: 'password flag of influx',
    flags: [
      { long: '-password', takes: 'next' },
      { long: '--password', takes: 'next' },
      { long: '--token', short: '-t', takes: 'next' },
    ],
  },
  {
    words: ['az'],
    names: ['az'],
    needs: 'login',
    rule: 'password flag of az login',
    flags: [{ short: '-p', long: '--password', takes: 'either' }],
  },
  {
    words: ['rabbitmqctl', 'net'],
    names: ['rabbitmq'],
    rule: 'password argument after a subcommand',
    flags: [],
    custom: positionalPassword,
  },
  {
    words: ['useradd', 'usermod'],
    names: ['useradd'],
    rule: 'password flag of useradd',
    flags: [{ short: '-p', long: '--password', takes: 'either' }],
  },
  {
    words: ['sqlplus', 'sqlcl', 'sql', 'rman', 'sqlldr', 'expdp', 'impdp'],
    names: ['sqlplus', 'oracle'],
    rule: 'user/password@db argument',
    flags: [],
    positional: true,
  },
  // psql, pg_dump, pg_restore, ssh, scp, tar, cp, mkdir take no password on a flag: `-p` is a port
  // or a mode there, and a password reaches them by PGPASSWORD (a name rule) or a prompt.
];
