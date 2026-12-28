// The infra agent's loop (ISS-1847, REQ-126 BC-4..9): list the commands core approved, claim each
// once, run it as the named command it is, and report what it saw under the signature core made at
// the claim. A command for a machine this host does not hold is left alone; one whose claim core
// refuses is skipped by name. Nothing here decides whether a command may run: core did that, and the
// agent only refuses what it cannot run as a named command.

import { dropAccess, mintAccess } from './access.mjs';
import { brokerActions } from './broker.mjs';
import { coolifyActions } from './coolify.mjs';
import { dockerActions } from './docker.mjs';
import { digestOfFile, runFile, runToFile } from './exec.mjs';
import { hostActions } from './host.mjs';
import { k8sActions } from './k8s.mjs';
import { runKubectl } from './kubectl-argv.mjs';
import { AgentRefusal, scopeToService, unsupported } from './params.mjs';
import { withHandedValues } from './handed-values.mjs';
import { heldSecretValues } from './held-secrets.mjs';
import { scrub, tailChars } from './scrub.mjs';
import { withStanding } from './standing.mjs';

const EXECUTORS = { docker: dockerActions, k8s: k8sActions, coolify: { ...coolifyActions, ...brokerActions }, host: hostActions };
const SECRET_KEY = /secret|passw|token|credential|private[_-]?key|api[_-]?key|auth/i;
const RESULT_MAX = 4000;
const REPORT_RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000, 120_000];
const ORDER_BOUND_MS = 20 * 60_000;

/** The exit code of the process an order started, as its own report field (ISS-2338 c3); nothing where it started none. */
export function exitCodeOf(outcome) {
  const code = outcome?.after?.exitCode;
  return Number.isInteger(code) && code >= -1 && code <= 255 ? { exitCode: code } : {};
}

/** An object safe to report: keys named like a secret dropped, strings scrubbed, shape kept. */
export function reportable(value, held) {
  if (Array.isArray(value)) return value.map((v) => reportable(v, held));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !SECRET_KEY.test(k))
        .map(([k, v]) => [k, reportable(v, held)]),
    );
  }
  return typeof value === 'string' ? scrub(value, held) : value;
}

export function createAgent(config, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => new Date());
  const run = deps.run ?? runFile;
  const toFile = deps.toFile ?? runToFile;
  const digest = deps.digest ?? digestOfFile;

  const held = () =>
    [
      ...config.projects.map((p) => env[p.tokenEnv]),
      ...config.projects.flatMap((p) => Object.values(p.servers).map((s) => (s.tokenEnv ? env[s.tokenEnv] : undefined))),
      ...heldSecretValues(config, env),
    ].filter(Boolean);

  async function core(project, method, path, body) {
    const token = env[project.tokenEnv];
    if (!token) throw new Error(`the environment variable ${project.tokenEnv} is not set; the agent cannot call core for project ${project.id}`);
    const res = await fetchImpl(`${config.coreUrl}/api/projects/${project.id}/servers/commands${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, ok: res.ok, data, text };
  }

  async function execute(server, command) {
    const executor = EXECUTORS[server.kind];
    const action = executor?.[command.action];
    if (!executor || typeof action !== 'function') throw unsupported(server.kind, command.action);
    const ctx = { server: scopeToService(server, command.service), mode: command.mode, env, projectId: command.projectId, params: command.params ?? {}, run, toFile, digest, fetch: fetchImpl, now };
    return action(ctx);
  }

  async function reportUntilAccepted(project, id, report) {
    const delays = deps.reportRetryMs ?? REPORT_RETRY_MS;
    for (let attempt = 0; ; attempt++) {
      let sent;
      try {
        sent = await core(project, 'POST', `/${id}/report`, report);
      } catch (e) {
        sent = { status: 0, ok: false, data: null, text: `unreachable: ${e?.message ?? e}` };
      }
      const retryable = sent.status === 0 || sent.status === 429 || sent.status >= 500;
      if (sent.ok || !retryable || attempt >= delays.length) return sent;
      log(`report ${id} not taken (${sent.status}); retrying in ${delays[attempt]} ms`);
      await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(delays[attempt]);
    }
  }

  async function runOne(project, command) {
    const server = project.servers[command.server];
    if (!server) return { id: command.id, skipped: 'machine not held by this agent' };
    if (server.environment !== command.environment) {
      log(`skip ${command.id}: ${command.server} is ${command.environment} in core but ${server.environment} in this agent's config`);
      return { id: command.id, skipped: 'environment differs from this agent config' };
    }
    const claim = await core(project, 'POST', `/${command.id}/claim`);
    if (!claim.ok) {
      const code = claim.data?.code ?? claim.data?.refusals?.[0]?.code ?? claim.status;
      log(`claim ${command.id} refused: ${code}`);
      return { id: command.id, skipped: `claim refused ${code}` };
    }
    const { signature, command: signed, machine, values } = claim.data;
    const { command: claimed, secrets: handed } = withHandedValues(signed, values);
    let outcome;
    try {
      outcome = await bounded(execute(withStanding(server, machine, log), claimed), claimed);
    } catch (e) {
      outcome =
        e instanceof AgentRefusal
          ? { ok: false, result: e.message }
          : { ok: false, result: `AGENT_COMMAND_ERROR: ${e?.message ?? e}` };
    }
    const secrets = [...held(), ...handed];
    const report = {
      signature,
      ok: outcome.ok === true,
      before: outcome.before ? reportable(outcome.before, secrets) : null,
      after: outcome.after ? reportable(outcome.after, secrets) : null,
      result: tailChars(scrub(outcome.result || '(no output)', secrets), RESULT_MAX),
      ...exitCodeOf(outcome),
    };
    let sent = await reportUntilAccepted(project, command.id, report);
    if (!sent.ok) log(`report ${command.id} refused: ${sent.status} ${sent.text.slice(0, 200)}`);
    if (sent.status === 422 && (report.before || report.after)) sent = await reportBare(project, command.id, report, sent);
    return { id: command.id, action: command.action, ok: report.ok, reported: sent.ok };
  }

  async function reportBare(project, id, report, refused) {
    const code = refused.data?.code ?? refused.data?.refusals?.[0]?.code ?? `HTTP_${refused.status}`;
    const note = `AGENT_REPORT_REFUSED: core refused this order's report (${code}), so its before and after are not kept`;
    const bare = { signature: report.signature, ok: report.ok, before: null, after: null, result: tailChars(`${report.result}\n${note}`, RESULT_MAX), ...(report.exitCode === undefined ? {} : { exitCode: report.exitCode }) };
    const sent = await reportUntilAccepted(project, id, bare);
    if (!sent.ok) log(`report ${id} without before and after refused: ${sent.status} ${sent.text.slice(0, 200)}`);
    return sent;
  }

  function bounded(running, command) {
    const ms = deps.orderBoundMs ?? ORDER_BOUND_MS;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ ok: false, result: `AGENT_COMMAND_TIMEOUT: ${command.action} on ${command.params?.target ?? command.server} did not finish within ${Math.round(ms / 1000)} s; what it changed is unknown, so read its state before ordering it again` }),
        ms,
      );
    });
    return Promise.race([running, late]).finally(() => clearTimeout(timer));
  }

  async function accessCore(project, method, path, body) {
    const token = env[project.tokenEnv];
    if (!token) throw new Error(`the environment variable ${project.tokenEnv} is not set; the agent cannot call core for project ${project.id}`);
    const res = await fetchImpl(`${config.coreUrl}/api/projects/${project.id}/servers/access-grants${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, ok: res.ok, data, text };
  }

  const failure = (e) =>
    e instanceof AgentRefusal ? e.message : `AGENT_ACCESS_ERROR: ${e?.message ?? e}`;

  /** Mint the credential of one approved grant, and report its handle and host path, never its value. */
  async function mintOne(project, grant) {
    const server = project.servers[grant.server];
    if (!server) return { id: grant.id, skipped: 'machine not held by this agent' };
    if (server.environment !== grant.environment) return { id: grant.id, skipped: 'environment differs from this agent config' };
    const claim = await accessCore(project, 'POST', `/${grant.id}/claim`);
    if (!claim.ok) return { id: grant.id, skipped: `claim refused ${claim.data?.code ?? claim.status}` };
    const { signature, grant: claimed } = claim.data;
    let minted;
    let secrets = [];
    try {
      minted = await mintAccess({ server, grant: claimed, env, run, now, projectId: project.id });
      secrets = minted.secrets ?? [];
    } catch (e) {
      minted = { failed: failure(e) };
    }
    const report = minted.failed
      ? { signature, ok: false, result: tailChars(scrub(minted.failed, [...held(), ...secrets]), RESULT_MAX) }
      : { signature, ok: true, handle: minted.handle, ...(minted.handoffPath ? { handoffPath: minted.handoffPath } : {}), ...(minted.certificate ? { certificate: minted.certificate } : {}), result: tailChars(scrub(minted.result, [...held(), ...secrets]), RESULT_MAX) };
    const sent = await accessCore(project, 'POST', `/${grant.id}/report`, report);
    if (!sent.ok) log(`access report ${grant.id} refused: ${sent.status} ${sent.text.slice(0, 200)}`);
    if (!sent.ok && report.ok && minted.handle && claimed.kind !== 'ssh_cert') {
      // core refused the report, so the grant still stands `issuing` while the credential is live on the host:
      // end both here, drop the credential and report the grant failed, naming core's refusal
      return endRefused(project, grant, claimed, signature, minted.handle, sent);
    }
    return { id: grant.id, kind: grant.kind, ok: report.ok, reported: sent.ok };
  }

  async function endRefused(project, grant, claimed, signature, handle, refused) {
    const server = project.servers[grant.server];
    const code = refused.data?.code ?? `HTTP_${refused.status}`;
    let dropped = true;
    try {
      await dropAccess({ server, grant: { ...claimed, handle }, env, run, now });
    } catch (e) {
      dropped = false;
      log(`access ${grant.id}: could not drop the credential after core refused its report: ${failure(e)}`);
    }
    const result = `core refused the report (${code}); the credential was ${dropped ? 'dropped' : 'not dropped, and stays on the host until the grant ends'}, so the grant is not issued`;
    const sent = await accessCore(project, 'POST', `/${grant.id}/report`, { signature, ok: false, result: tailChars(result, RESULT_MAX) });
    if (!sent.ok) log(`access failure report ${grant.id} refused: ${sent.status} ${sent.text.slice(0, 200)}`);
    return { id: grant.id, kind: grant.kind, ok: false, reported: sent.ok, refused: code };
  }

  /** Drop the credential of one ended grant on the host, then say so. */
  async function dropOne(project, grant) {
    const server = project.servers[grant.server];
    if (!server) return { id: grant.id, skipped: 'machine not held by this agent' };
    let body;
    try {
      const dropped = await dropAccess({ server, grant, env, run, now });
      body = { ok: true, result: dropped.result };
    } catch (e) {
      body = { ok: false, result: tailChars(scrub(failure(e), held()), RESULT_MAX) };
    }
    const sent = await accessCore(project, 'POST', `/${grant.id}/dropped`, body);
    if (!sent.ok) log(`access dropped ${grant.id} refused: ${sent.status} ${sent.text.slice(0, 200)}`);
    return { id: grant.id, dropped: body.ok, reported: sent.ok };
  }

  async function accessTick() {
    const done = [];
    for (const project of config.projects) {
      const approved = await accessCore(project, 'GET', '?state=approved');
      if (!approved.ok) {
        log(`access list for ${project.id} answered ${approved.status}: ${approved.text.slice(0, 200)}`);
        continue;
      }
      for (const grant of [...(approved.data?.grants ?? [])].reverse()) done.push(await mintOne(project, grant));
      const ended = await accessCore(project, 'GET', '?drop=pending');
      for (const grant of ended.data?.grants ?? []) done.push(await dropOne(project, grant));
    }
    return done;
  }

  async function linesCore(project, method, path, body) {
    const token = env[project.tokenEnv];
    if (!token) throw new Error(`the environment variable ${project.tokenEnv} is not set; the agent cannot call core for project ${project.id}`);
    const res = await fetchImpl(`${config.coreUrl}/api/projects/${project.id}/servers/session-lines${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: res.status, ok: res.ok, data, text };
  }

  /** One session line, run under the same guards as a named command: a kubectl argv through its classifier, an exec through the executor's own. */
  async function executeLine(server, order, mode) {
    const scoped = scopeToService(server, order.service);
    const ctx = { server: scoped, mode, env, params: {}, run, toFile, digest, fetch: fetchImpl, now };
    if (order.kind === 'kubectl') {
      if (server.kind !== 'k8s') throw new AgentRefusal('AGENT_SESSION_LINE_KIND', `a kubectl line is for a k8s machine; ${server.name} is ${server.kind}`);
      return runKubectl(ctx, order.argv);
    }
    const exec = EXECUTORS[server.kind]?.exec;
    if (order.kind !== 'exec' || typeof exec !== 'function' || server.kind === 'k8s') {
      throw new AgentRefusal('AGENT_SESSION_LINE_KIND', `a ${order.kind} line has no executor on a ${server.kind} machine`);
    }
    return exec({ ...ctx, params: { target: order.target, command: order.command, ...(order.index === undefined ? {} : { index: order.index }), ...(order.composeService === undefined ? {} : { composeService: order.composeService }) } });
  }

  /** Claim one pending session line, run it, and report what it printed; a line of a machine this agent does not hold is left. */
  async function runLine(project, line) {
    const server = project.servers[line.server];
    if (!server) return { id: line.id, skipped: 'machine not held by this agent' };
    if (server.environment !== line.environment) return { id: line.id, skipped: 'environment differs from this agent config' };
    const claim = await linesCore(project, 'POST', `/${line.id}/claim`);
    if (!claim.ok) {
      const code = claim.data?.code ?? claim.data?.refusals?.[0]?.code ?? claim.status;
      log(`claim of session line ${line.id} refused: ${code}`);
      return { id: line.id, skipped: `claim refused ${code}` };
    }
    const { signature, order, line: claimed, machine } = claim.data;
    let outcome;
    try {
      outcome = await executeLine(withStanding(server, machine, log), order, claimed.mode);
    } catch (e) {
      outcome = e instanceof AgentRefusal ? { ok: false, result: e.message } : { ok: false, result: `AGENT_COMMAND_ERROR: ${e?.message ?? e}` };
    }
    const report = { signature, ok: outcome.ok === true, result: tailChars(scrub(outcome.result || '(no output)', held()), RESULT_MAX) };
    const sent = await linesCore(project, 'POST', `/${line.id}/report`, report);
    if (!sent.ok) log(`report of session line ${line.id} refused: ${sent.status} ${sent.text.slice(0, 200)}`);
    return { id: line.id, kind: line.kind, ok: report.ok, reported: sent.ok };
  }

  async function sessionLinesTick() {
    const done = [];
    for (const project of config.projects) {
      const listed = await linesCore(project, 'GET', '?state=pending');
      if (!listed.ok) {
        log(`session lines for ${project.id} answered ${listed.status}: ${listed.text.slice(0, 200)}`);
        continue;
      }
      for (const line of listed.data?.lines ?? []) done.push(await runLine(project, line));
    }
    return done;
  }

  /** One pass: every approved command of every project this agent serves, oldest first. */
  async function tick() {
    const done = [];
    for (const project of config.projects) {
      const listed = await core(project, 'GET', '?state=approved&limit=100');
      if (!listed.ok) {
        log(`list for ${project.id} answered ${listed.status}: ${listed.text.slice(0, 200)}`);
        continue;
      }
      for (const command of [...(listed.data?.commands ?? [])].reverse()) {
        done.push(await runOne(project, command));
      }
    }
    done.push(...(await accessTick()));
    done.push(...(await sessionLinesTick()));
    return done;
  }

  return { tick };
}
