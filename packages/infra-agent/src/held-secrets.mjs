// A set_env `secret://<name>` is a value the machine's env file holds, mapped by its config's "secrets" (ISS-2321 c13; README).

const HELD_SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const MACHINE_REF = /^secret:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})$/;
const PROJECT_REF = /^secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}$/;
const SCHEME = 'secret://';
const KINDS_WITH_ENV = ['docker', 'k8s', 'coolify'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function heldSecretsFault(raw, where, tokens) {
  if (raw.secrets === undefined) return null;
  const at = `${where}.secrets`;
  if (!KINDS_WITH_ENV.includes(raw.kind)) return [at, `a ${raw.kind} machine has no set_env, so it holds no secret an order names`];
  if (!isObject(raw.secrets) || Object.keys(raw.secrets).length === 0) {
    return [at, 'maps each secret an order names as secret://<name> to the variable of the env file that holds it: { "<name>": "<ENV_VAR>" }'];
  }
  for (const [name, variable] of Object.entries(raw.secrets)) {
    if (!HELD_SECRET_NAME.test(name)) return [at, `"${name}" is no name an order can write as secret://<name> (a letter or digit, then up to 79 of letters, digits, dot, dash, underscore)`];
    if (typeof variable !== 'string' || !ENV_NAME.test(variable)) return [`${at}.${name}`, 'must be the NAME of an environment variable of the env file (upper-case letters, digits, underscore), never the secret itself'];
    if (tokens.includes(variable) || variable.startsWith('FORGE_INFRA_TOKEN_')) {
      return [`${at}.${name}`, `${variable} is the agent's own token, which no order may write into a service; give the secret its own variable`];
    }
  }
  return null;
}

export function heldSecretValues(config, env) {
  return config.projects.flatMap((p) =>
    Object.values(p.servers).flatMap((s) => Object.values(s.secrets ?? {}).map((v) => env[v])),
  ).filter((v) => typeof v === 'string' && v.length > 0);
}

export function resolveHeldSecrets(set, server, env) {
  const unresolved = [];
  const notHanded = [];
  const out = {};
  for (const [key, value] of Object.entries(set)) {
    const machine = typeof value === 'string' ? MACHINE_REF.exec(value) : null;
    if (typeof value === 'string' && PROJECT_REF.test(value)) {
      notHanded.push(`"${value.slice(SCHEME.length)}"`);
      continue;
    }
    if (!machine) {
      out[key] = value;
      continue;
    }
    const variable = server.secrets?.[machine[1]];
    const held = variable ? env?.[variable] : undefined;
    if (!variable) unresolved.push(`"${machine[1]}" (${server.name} has no "secrets" entry for it in this agent's config)`);
    else if (typeof held !== 'string' || held.length === 0) unresolved.push(`"${machine[1]}" (its variable ${variable} is not set in this agent's env file)`);
    else out[key] = held;
  }
  if (notHanded.length) {
    return {
      code: 'AGENT_PROJECT_VALUE_NOT_HANDED',
      detail: `the project held ${notHanded.join(', ')} came with no value handed at the claim, so nothing was written; order it again once the project holds it`,
    };
  }
  if (unresolved.length) {
    return {
      code: 'AGENT_HELD_VALUE_UNRESOLVED',
      detail: `the machine held ${unresolved.join('; ')} cannot be resolved. Such a reference names a value this machine holds: the machine's "secrets" in the agent's config maps the name to a variable of the agent's env file, which holds the value. Nothing was written`,
    };
  }
  return { set: out };
}
