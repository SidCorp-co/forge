/** The claimed command with each value core handed (ISS-2321 c12) in place of its `secret://<scope>/<name>`, and the values to scrub. */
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
