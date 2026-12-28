// The values core hands beside a claim (ISS-2321 c12): a set_env order names a project secret by
// `secret://<scope>/<name>`, and the claim answers its value keyed by that reference. The agent puts
// each value in place of its reference for the run only, and scrubs every one from what it reports.

/** The claimed command with each handed value in place of its reference, and the values to scrub. */
export function withHandedValues(command, values) {
  const handed = values && typeof values === 'object' ? values : {};
  const secrets = Object.values(handed).filter((v) => typeof v === 'string' && v.length > 0);
  const env = command?.params?.env;
  if (secrets.length === 0 || !env || typeof env !== 'object') return { command, secrets };
  const placed = Object.fromEntries(
    Object.entries(env).map(([k, v]) => [k, typeof v === 'string' && Object.hasOwn(handed, v) ? handed[v] : v]),
  );
  return { command: { ...command, params: { ...command.params, env: placed } }, secrets };
}
