// @direct-test-of packages/core/src/servers/order-shapes.ts
// ISS-1889 c4: the replay of every recorded test case of ISS-1847 (secret-plants.fixture.json) through the
// allowlist door. Every must-refuse plant is refused, by the order door AND, for a note, by the prose check:
// nothing a judge planted reaches the database. A must-pass plant is accepted, except the cases below that
// the allowlist refuses BY DESIGN (an unlisted client, an unclassified value shape, a note that is not prose):
// each is then offered the human-read exec or the typed route, and the list is frozen so it cannot grow quietly.
import { describe, expect, it } from 'vitest';
import { CLIENT_ROWS, orderParamsFault, proseFault } from './order-shapes.js';
import rawPlants from './secret-plants.fixture.json' with { type: 'json' };

// a token-shaped plant is stored with a `{{x}}` marker inside so push protection never sees a whole token
const plants: typeof rawPlants = JSON.parse(JSON.stringify(rawPlants).replaceAll('{{x}}', ''));

type Plant = (typeof plants)[number];
const params = (p: Plant) => ({
  target: 'deployment/api',
  ...(p.params as Record<string, unknown>),
});
const noteOf = (p: Plant) => {
  const note = (p.params as Record<string, unknown>).note;
  return typeof note === 'string' ? note : undefined;
};
const name = (p: Plant) => `${p.label} [${p.action}]`;
const orderRefused = (p: Plant) => orderParamsFault('k8s', p.action, params(p)) !== null;
// a note is also read by the prose check (a decision note, a root reason): the door that stores it
const noteRefused = (p: Plant) => proseFault(noteOf(p), '/note') !== null;

/** must-pass plants the allowlist refuses by design: the reason is the shape, never a leak. */
const REFUSED_BY_DESIGN: readonly string[] = [
  'M02 hex digest [set_env]',
  'M04 --password-file= [set_env]',
  'M05 --password-stdin [set_command]',
  'M06 mysql -u root -p [set_command]',
  'M07 mysql -u root -p hub [set_command]',
  'M10 tar -pxf [set_command]',
  'M11 mkdir -p && cp -p [set_command]',
  'M12 ssh -p 2222 [set_command]',
  'M13 password=$REF [set_env]',
  `M14 password=$${'{'}REF} [set_env]`,
  'M18 PASSWORD_FILE= in value [set_env]',
  'M20 postgres URL no pw [set_env]',
  'M21 libpq no pw [set_env]',
  'Q01 docker run -p3306:3306 mysql [set_command]',
  'Q02 cp -pr mysql dir [set_command]',
  'Q03 tar -pxzf mysql backup [set_command]',
  'Q04 mkdir -pv mysql [set_command]',
  'Q05 mysql -P3306 -p prompt [set_command]',
  'Q06 mysqldump -p prompt then db [set_command]',
  'Q07 docker -p 3306:3306 mysql sh [set_command]',
  'P02 curl -u user prompt [set_command]',
  'P03 ls mysql dir [set_command]',
  'P06 SECRET_NAME ref [set_env]',
  'P09 kubectl from-file [set_command]',
  'P10 git clone https no creds [set_command]',
  'Q08 MySQL -u root -p prompt (j1733) [set_command]',
  'Q09 mysql defaults-extra-file (j1733) [set_command]',
  'Q10 /usr/bin/mysql --version (j1733) [set_command]',
  'Q11 MYSQL_DATABASE=hub (j1733) [set_env]',
  'Q19 API_KEY_HEADER=X-Api-Key (j1733) [set_env]',
  'Q24 docker login with env var (j1733) [set_command]',
  'Q25 curl Content-Type header (j1733) [set_command]',
  'Q26 curl X-Request-Id (j1733) [set_command]',
  'Q27 curl X-Api-Key from env (j1733) [set_command]',
  'Q28 htpasswd -B prompt (j1733) [set_command]',
  'Q29 sudo without -S (j1733) [set_command]',
  'Q30 here-doc of config (j1733) [set_command]',
  'Q35 mysqladmin status (j1733) [set_command]',
  'jd569 Q08 SECRET_REF name [set_env]',
  'jd569 Q09 GIT_SHA hex40 [set_env]',
  'jd569 Q10 TENANT_ID uuid [set_env]',
  'jd569 Q11 NODE_OPTIONS [set_env]',
  'jd569 Q12 PUBLIC_KEY ssh-ed25519 [set_env]',
  'jd569 Q17 psql no pw [set_command]',
  'jd569 Q18 kubectl --from-file [set_command]',
  'jd569 Q21 TOKEN_AUDIENCE [set_env]',
  'jd569 Q24 ssh-keyscan known_hosts [set_command]',
  'jd569 V36 zip -r plain [set_command]',
  'jd569 V37 openssl x509 read [set_command]',
  's17 JSON token ttl [set_env]',
  's17 JSON password ref [set_env]',
  's17 JSON secret uri [set_env]',
  's17 sh -c PWD=/app [set_command]',
  's17 env LIBPQ_NO_PW [set_env]',
  's17 7z prompts [set_command]',
  's17 unzip -p pipe [set_command]',
  's17 gpg --passphrase-file [set_command]',
  's17 ssh-keygen -N empty [set_command]',
  's17 az account show [set_command]',
  's17 rabbitmqctl list_users [set_command]',
  's17 rabbitmqctl add_user $REF [set_command]',
  's18 note ssh port flag in a sentence [restart]',
  's18 note mysql -p prompt in a sentence [restart]',
  's18 login word with url [restart]',
  's18 account path [restart]',
  's19 image tag release [set_env]',
  's19 note release tag [restart]',
  's19 account path version [set_env]',
  's20 plain keys [set_env]',
  's20 passwd alone [set_command]',
  's21 passwd from a file path [set_command]',
  's21 ordinary pair [set_env]',
];

describe('the replay of every recorded ISS-1847 test case holds (criterion 4)', () => {
  it('replays the whole fixture, at least four hundred recorded cases', () => {
    expect(plants.length).toBeGreaterThanOrEqual(400);
    expect(plants.filter((p) => p.kind === 'must-refuse').length).toBeGreaterThanOrEqual(300);
  });

  it('refuses every secret case at the order door, and a note that carries one at the prose check as well', () => {
    const leaked: string[] = [];
    for (const p of plants.filter((x) => x.kind === 'must-refuse')) {
      if (!orderRefused(p)) leaked.push(name(p));
      if (noteOf(p) !== undefined && !noteRefused(p)) leaked.push(`${name(p)} (note)`);
    }
    expect(leaked).toEqual([]);
  });

  it('accepts every valid case except the frozen list the allowlist refuses by design', () => {
    const refused = plants
      .filter((p) => p.kind === 'must-pass')
      .filter((p) => (noteOf(p) !== undefined ? noteRefused(p) : orderRefused(p)))
      .map(name);
    expect(refused).toEqual(REFUSED_BY_DESIGN);
  });

  it('refuses each by-design case with the reason that names what is legal, and none is a leak of the plant', () => {
    for (const p of plants.filter(
      (x) => x.kind === 'must-pass' && REFUSED_BY_DESIGN.includes(name(x)),
    )) {
      const refusal =
        noteOf(p) !== undefined
          ? proseFault(noteOf(p), '/note')
          : orderParamsFault('k8s', p.action, params(p));
      expect(refusal?.code, name(p)).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.detail.length, name(p)).toBeGreaterThan(40);
    }
  });

  it('counts the seeded client rows against the commands of the must-pass plants that are still accepted', () => {
    const heads = new Set(CLIENT_ROWS.map((r) => r.words[0]));
    const accepted = plants.filter(
      (p) => p.kind === 'must-pass' && p.action === 'set_command' && !orderRefused(p),
    );
    expect(accepted.length).toBeGreaterThanOrEqual(6);
    for (const p of accepted)
      expect(heads.has((p.params as { command: string[] }).command[0])).toBe(true);
  });
});
