// The agent's copy of the closed lists it must agree with core on (packages/contracts/src/servers.ts).
// It has no dependency, so it cannot import them; vocabulary.test.mjs holds the two equal.
export const SERVER_KINDS = ['docker', 'k8s', 'coolify', 'host'];
export const SERVER_ENVIRONMENTS = ['dev', 'stg', 'prod'];
export const SERVER_ACTIONS = ['status', 'logs', 'events', 'metrics', 'read', 'data_read', 'set_env', 'set_command', 'restart', 'deploy', 'backup_db', 'rollback', 'add_service', 'remove_service', 'exec', 'delete_pod', 'scale', 'delete'];
