/** The claimed command with each value core handed (ISS-2321 c12) in place of its `secret://<scope>/<name>`, and the values to scrub. */
export function withHandedValues(command, values) {
  const handed = values && typeof values === 'object' ? values : {};
  const secrets = Object.values(handed).filter((v) => typeof v === 'string' && v.length > 0);
  if (secrets.length === 0) return { command, secrets };
  if (command?.action === 'add_service') return { command: withFileValues(command, handed), secrets };
  const env = command?.params?.env;
  if (!env || typeof env !== 'object') return { command, secrets };
  const placed = Object.fromEntries(
    Object.entries(env).map(([k, v]) => [k, typeof v === 'string' && Object.hasOwn(handed, v) ? handed[v] : v]),
  );
  return { command: { ...command, params: { ...command.params, env: placed } }, secrets };
}

/** A project secret named inside a config file's text (REQ-152 BC-8). */
export const PROJECT_REF_IN_TEXT = /secret:\/\/[a-z][a-z0-9-]{0,62}\/[a-z][a-z0-9-]{0,62}/g;

function withFileValues(command, handed) {
  const files = command.params?.files;
  if (!Array.isArray(files)) return command;
  const placed = files.map((f) =>
    f && typeof f.content === 'string'
      ? { ...f, content: f.content.replace(PROJECT_REF_IN_TEXT, (ref) => (Object.hasOwn(handed, ref) ? handed[ref] : ref)) }
      : f,
  );
  return { ...command, params: { ...command.params, files: placed } };
}
