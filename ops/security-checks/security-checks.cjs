'use strict';
// REQ-149 security checks (ISS-2148): dependency-audit, secret-scan, host-diff, edge-log, db-drift.
// One file, two runtimes. As a script schedule's body (kind script) it runs in Forge's sandbox, where
// `ctx` exists, reads a machine only through the declared ctx.ops.<name>() reads, keeps its stored
// state in ctx.state and tells ctx.notify. As `node security-checks.cjs <check> ...` on a box it
// collects its observation itself and reports through the finding door
// (POST /api/projects/:id/security/findings/report), which is the stored state there.
// Every check is a pure function (observation, params) -> findings [{ fingerprint, summary }]; what is
// NEW against stored state is `freshAgainst` (sandbox) or the door's `fresh` (box). Nothing here
// writes to a machine, and no summary ever carries a secret value.

// ---------- pure core ----------

const SEVERITY = { low: 1, moderate: 2, medium: 2, high: 3, critical: 4 };
const sevAtLeast = (s, min) => (SEVERITY[String(s || '').toLowerCase()] || 1) >= (SEVERITY[min || 'low'] || 1);

function h32(s, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}
const hash = (s) =>
  h32(s, 2166136261).toString(16).padStart(8, '0') + h32(s, 0x9747b28c).toString(16).padStart(8, '0');

/** One stable word of at most 200 characters (the finding door's rule): the parts joined, spaces folded. */
function fp(...parts) {
  const w = parts.map((p) => String(p).replace(/\s+/g, '_')).join(':');
  return w.length <= 200 ? w : `${w.slice(0, 180)}~${hash(w)}`;
}
const one = (s, n) => String(s).replace(/\s+/g, ' ').trim().slice(0, n);
const finding = (fingerprint, summary) => ({ fingerprint, summary: one(summary, 500) });
const dedupe = (fs) => [...new Map(fs.map((f) => [f.fingerprint, f])).values()];

/**
 * What is new against stored state. `state.fps` holds the hash of every fingerprint seen on the last
 * firing; the next state is exactly what is observed now, so a finding that went away and came back
 * alerts again, and the state never outgrows one firing's findings. `learn` records the first
 * firing's findings as the baseline without an alert (an explicit opt-in per schedule).
 */
function freshAgainst(findings, state, opts) {
  const stored = new Set((state && state.fps) || []);
  const first = !(state && Array.isArray(state.fps));
  const hashed = findings.map((f) => ({ f, h: hash(f.fingerprint) }));
  let fresh = hashed.filter((x) => !stored.has(x.h)).map((x) => x.f);
  if (first && opts && opts.learn) fresh = [];
  return { fresh, next: { fps: [...new Set(hashed.map((x) => x.h))] } };
}

/** The lines a box script prints: an alert per fresh finding (at most `cap`), and one event naming the counts. */
function alertLines(check, fresh, observed, cap) {
  if (fresh.length === 0) return [];
  const max = cap || 20;
  const lines = fresh.slice(0, max).map((f) => `::forge alert check=${check} fingerprint=${f.fingerprint} ${one(f.summary, 300)}`);
  if (fresh.length > max) lines.push(`::forge alert check=${check} fingerprint=${fp(check, 'more')} ${fresh.length - max} more new findings, see the finding record`);
  lines.push(`::forge event check=${check} observed=${observed} fresh=${fresh.length}`);
  return lines;
}

// --- addresses ---
function ipBig(input) {
  const s = String(input).split('%')[0].trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  if (mapped) return ipBig(mapped[1]);
  if (s.includes('.') && !s.includes(':')) {
    const p = s.split('.');
    if (p.length !== 4) return null;
    let n = 0n;
    for (const x of p) {
      if (!/^\d{1,3}$/.test(x) || Number(x) > 255) return null;
      n = n * 256n + BigInt(Number(x));
    }
    return { v: 4, n };
  }
  if (!s.includes(':')) return null;
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const hp = halves[0] ? halves[0].split(':') : [];
  const tp = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups = hp;
  if (halves.length === 2) {
    const fill = 8 - hp.length - tp.length;
    if (fill < 0) return null;
    groups = [...hp, ...new Array(fill).fill('0'), ...tp];
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  let n = 0n;
  for (const g of groups) n = n * 65536n + BigInt(parseInt(g, 16));
  return { v: 6, n };
}
function parseNet(cidr) {
  const [a, l] = String(cidr).split('/');
  const ip = ipBig(a);
  if (!ip) return null;
  const bits = ip.v === 4 ? 32 : 128;
  const len = l === undefined ? bits : /^\d+$/.test(l) ? Number(l) : -1;
  if (len < 0 || len > bits) return null;
  const mask = ((1n << BigInt(len)) - 1n) << BigInt(bits - len);
  return { v: ip.v, base: ip.n & mask, mask, cidr: String(cidr) };
}
const inNet = (ip, net) => !!ip && ip.v === net.v && (ip.n & net.mask) === net.base;
const nets = (list, what) =>
  (list || []).map((c) => {
    const n = parseNet(c);
    if (!n) throw new Error(`${what}: "${c}" is not an address or CIDR`);
    return n;
  });
const isLoopback = (ip) => !!ip && ((ip.v === 4 && ip.n >> 24n === 127n) || (ip.v === 6 && ip.n === 1n));

// --- (a) dependency-audit ---
/** A stream of concatenated JSON values (govulncheck -json prints pretty objects back to back). */
function jsonStream(text) {
  const out = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth++ === 0) start = i;
    } else if (c === '}' && --depth === 0) out.push(JSON.parse(text.slice(start, i + 1)));
  }
  if (depth !== 0) throw new Error('govulncheck output ends inside a JSON object');
  return out;
}

function npmFindings(dir, kind, text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`${kind} audit in ${dir}: output is not JSON: ${one(text, 120)}`); }
  if (j && j.error) throw new Error(`${kind} audit in ${dir} failed: ${one(JSON.stringify(j.error), 200)}`);
  const out = [];
  if (j && j.vulnerabilities && typeof j.vulnerabilities === 'object') {
    for (const v of Object.values(j.vulnerabilities)) {
      for (const via of v.via || []) {
        if (typeof via !== 'object') continue;
        out.push({ sev: via.severity || v.severity, f: finding(fp('dep', 'npm', via.name || v.name, via.source || via.url || via.title), `${via.name || v.name} ${via.severity || v.severity}: ${via.title || 'advisory'} ${via.url || ''} (${dir})`) });
      }
    }
  } else if (j && j.advisories && typeof j.advisories === 'object') {
    for (const a of Object.values(j.advisories)) {
      out.push({ sev: a.severity, f: finding(fp('dep', 'npm', a.module_name, a.github_advisory_id || a.id), `${a.module_name} ${a.severity}: ${a.title} ${a.url || ''} (${dir})`) });
    }
  } else throw new Error(`${kind} audit in ${dir}: neither "vulnerabilities" nor "advisories" in the output; its shape is not one this check reads`);
  return out;
}
function goFindings(dir, text) {
  const msgs = jsonStream(text);
  const osv = new Map();
  for (const m of msgs) if (m.osv) osv.set(m.osv.id, m.osv);
  const out = [];
  for (const m of msgs) {
    const f = m.finding;
    if (!f || !f.trace || !f.trace[0] || !f.trace[0].function) continue; // symbol-level: the code calls it
    const t = f.trace[0];
    out.push({ sev: 'high', f: finding(fp('dep', 'go', t.module, f.osv), `${f.osv} in ${t.module}@${t.version || '?'}: ${(osv.get(f.osv) || {}).summary || 'called vulnerable symbol'}${f.fixed_version ? `; fixed in ${f.fixed_version}` : ''} (${dir})`) });
  }
  return out;
}
function cargoFindings(dir, text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`cargo audit in ${dir}: output is not JSON: ${one(text, 120)}`); }
  if (!j || !j.vulnerabilities || !Array.isArray(j.vulnerabilities.list)) throw new Error(`cargo audit in ${dir}: no vulnerabilities.list in the output`);
  return j.vulnerabilities.list.map((v) => ({ sev: (v.advisory && v.advisory.severity) || 'high', f: finding(fp('dep', 'cargo', v.package.name, v.advisory.id), `${v.package.name}@${v.package.version}: ${v.advisory.id} ${v.advisory.title} (${dir})`) }));
}
/** obs: { audits: [{ kind: npm|pnpm|govulncheck|cargo, dir, output }] }; params: { minSeverity } */
function dependencyAuditFindings(obs, params) {
  const min = (params && params.minSeverity) || 'moderate';
  const all = [];
  for (const a of obs.audits || []) {
    if (a.kind === 'npm' || a.kind === 'pnpm') all.push(...npmFindings(a.dir, a.kind, a.output));
    else if (a.kind === 'govulncheck') all.push(...goFindings(a.dir, a.output));
    else if (a.kind === 'cargo') all.push(...cargoFindings(a.dir, a.output));
    else throw new Error(`dependency-audit: "${a.kind}" is not an audit this check runs (npm, pnpm, govulncheck, cargo)`);
  }
  return dedupe(all.filter((x) => sevAtLeast(x.sev, min)).map((x) => x.f));
}

// --- (b) secret-scan ---
/** The git range of commits not yet scanned: after `lastSha` up to `head`, or the newest `initial` on a first run or a rewritten history. */
function scanRange(lastSha, head, opts) {
  const initial = (opts && opts.initial) || 50;
  if (lastSha && lastSha === head) return null;
  if (lastSha && !(opts && opts.lastIsAncestor === false)) return `${lastSha}..${head}`;
  return `-n ${initial} ${head}`;
}
/** obs: { report: string } the gitleaks JSON report, redacted; the secret and its match are never read. */
function secretScanFindings(obs) {
  let rows;
  try { rows = JSON.parse(obs.report); } catch { throw new Error(`secret-scan: the gitleaks report is not JSON: ${one(obs.report, 80)}`); }
  if (!Array.isArray(rows)) throw new Error('secret-scan: the gitleaks report is not a JSON array');
  return dedupe(rows.map((r) => finding(fp('secret', r.RuleID, r.File, String(r.Commit || '').slice(0, 8), r.StartLine), `${r.Description || r.RuleID} (${r.RuleID}) at ${r.File}:${r.StartLine}, commit ${String(r.Commit || '').slice(0, 8)}, by ${one(r.Email || r.Author || '?', 60)}`)));
}

// --- (c) host-diff ---
const lines = (t) => String(t || '').split('\n').map((l) => l.trim()).filter(Boolean);
const has = (list, x) => (list || []).includes(x);
/**
 * obs: { host, users, authkeys, cron, units, ports, containers, logins } as the operator's named reads
 * print them (README). params.allow: { users, keys (SHA256:...), cronFiles, units, ports, containers,
 * images (name prefixes), loginNets, ioc (CIDRs of attacker nets, flagged in a login's summary) }.
 */
function hostDiffFindings(obs, params) {
  const allow = (params && params.allow) || {};
  const h = obs.host;
  const out = [];
  for (const l of lines(obs.users)) {
    const f = l.split(':');
    const [name, uid, shell] = [f[0], Number(f[2]), f[6] || ''];
    const interactive = !/(nologin|false)$/.test(shell);
    if (!(uid === 0 || (uid >= 1000 && interactive)) || has(allow.users, name)) continue;
    out.push(finding(fp('host', h, 'user', name), `${h}: user ${name} (uid ${uid}, shell ${shell || '?'}) is new`));
  }
  for (const l of lines(obs.authkeys)) {
    const m = /^(\S+)\s+\d+\s+(SHA256:\S+)\s*(.*)$/.exec(l);
    if (!m) throw new Error(`host-diff: an authkeys line is not "<user> <bits> SHA256:<fp> <comment>": ${one(l, 80)}`);
    if (has(allow.keys, m[2])) continue;
    out.push(finding(fp('host', h, 'key', m[1], m[2]), `${h}: new authorized key for ${m[1]}: ${m[2]} ${one(m[3], 80)}`));
  }
  for (const l of lines(obs.cron)) {
    const i = l.indexOf('|');
    const file = i < 0 ? '?' : l.slice(0, i);
    const body = i < 0 ? l : l.slice(i + 1);
    if (/^\s*#/.test(body) || !body.trim() || has(allow.cronFiles, file)) continue;
    out.push(finding(fp('host', h, 'cron', file, hash(body.trim())), `${h}: cron entry in ${file}: ${one(body, 100)}`));
  }
  for (const l of lines(obs.units)) {
    const name = l.split(/\s+/)[0];
    if (!has(allow.units, name)) out.push(finding(fp('host', h, 'unit', name), `${h}: enabled systemd unit ${name} is new`));
  }
  for (const l of lines(obs.ports)) {
    const c = l.split(/\s+/);
    const local = c[4];
    if (!local || local.indexOf(':') < 0) continue;
    const port = local.slice(local.lastIndexOf(':') + 1);
    const addr = local.slice(0, local.lastIndexOf(':')).replace(/^\[|\]$/g, '');
    if (isLoopback(ipBig(addr))) continue;
    if (has(allow.ports, Number(port)) || has(allow.ports, port)) continue;
    const proc = /\(\("([^"]+)"/.exec(l);
    out.push(finding(fp('host', h, 'port', c[0], port), `${h}: ${c[0]} port ${port} listens on ${addr}${proc ? ` (${proc[1]})` : ''}, outside the compose and allowed ports`));
  }
  for (const l of lines(obs.containers)) {
    const [name, image = ''] = l.split(/\s+/);
    const repo = image.replace(/@.*$/, '').replace(/:[^/:]*$/, '');
    if (has(allow.containers, name) || (allow.images || []).some((p) => repo.startsWith(p))) continue;
    out.push(finding(fp('host', h, 'container', name, repo), `${h}: container ${name} from image ${repo} is not a known one`));
  }
  const known = nets(allow.loginNets, 'host-diff allow.loginNets');
  const bad = nets(allow.ioc, 'host-diff allow.ioc');
  for (const l of lines(obs.logins)) {
    const m = /Accepted (\S+) for (\S+) from (\S+) port/.exec(l);
    if (!m) continue;
    const ip = ipBig(m[3]);
    if (!ip) throw new Error(`host-diff: a login line carries no address: ${one(l, 80)}`);
    if (known.some((n) => inNet(ip, n))) continue;
    const hit = bad.some((n) => inNet(ip, n));
    out.push(finding(fp('host', h, 'login', m[2], m[3]), `${h}: ssh login of ${m[2]} by ${m[1]} from unknown address ${m[3]}${hit ? ' (a listed attacker network)' : ''}`));
  }
  return dedupe(out);
}

// --- (d) edge-log ---
const STOREFRONT = /^(GET|HEAD) \/(products?|collections?|product-category|shop|pages|blogs|cart|search)(\/|\?|$)/;
function parseEdgeLine(line) {
  const t = line.trim();
  if (!t) return null;
  if (t[0] === '{') {
    let j;
    try { j = JSON.parse(t); } catch { return null; }
    const xff = j['request_X-Forwarded-For'];
    const ip = (xff ? String(xff).split(',')[0].trim() : '') || j.ClientHost || j.remote_addr || j.client_ip;
    const req = `${j.RequestMethod || j.request_method || ''} ${j.RequestPath || j.request_uri || ''}`.trim();
    return ip ? { ip, req, ua: String(j['request_User-Agent'] || j.http_user_agent || '') } : null;
  }
  const m = /^(\S+) \S+ \S+ \[[^\]]*\] "(\S+) (\S+)[^"]*" \d{3} \S+(?: "[^"]*" "([^"]*)")?/.exec(t);
  return m ? { ip: m[1], req: `${m[2]} ${m[3]}`, ua: m[4] || '' } : null;
}
/** obs: { lines: [access log lines], iocs: [{ kind: net|user_agent, value }] } (the Forge list, scope log). */
function edgeLogFindings(obs, params) {
  const iocs = obs.iocs || [];
  const netList = iocs.filter((i) => i.kind === 'net').map((i) => ({ ...parseNet(i.value), cidr: i.value }));
  if (netList.some((n) => n.v === undefined)) throw new Error('edge-log: an IOC net in the list is not a CIDR');
  const uas = iocs.filter((i) => i.kind === 'user_agent').map((i) => i.value);
  if (netList.length === 0 && uas.length === 0) throw new Error('edge-log: the IOC list is empty; an empty list would be a check that cannot fire');
  const max = (params && params.storefrontMax) === undefined ? 5 : params.storefrontMax;
  const groups = new Map();
  for (const line of obs.lines || []) {
    const e = parseEdgeLine(line);
    if (!e) continue;
    const ip = ipBig(e.ip);
    const hits = [];
    const net = ip && netList.find((n) => inNet(ip, n));
    if (net) hits.push(['net', net.cidr]);
    const ua = uas.find((u) => e.ua.includes(u));
    if (ua) hits.push(['ua', ua]);
    for (const [kind, v] of hits) {
      const k = `${kind}|${v}|${e.ip}`;
      const g = groups.get(k) || { kind, v, ip: e.ip, n: 0, reqs: [], quiet: true };
      g.n++;
      if (g.reqs.length < 3) g.reqs.push(e.req);
      if (!(kind === 'net' && STOREFRONT.test(e.req))) g.quiet = false;
      groups.set(k, g);
    }
  }
  const out = [];
  for (const g of groups.values()) {
    if (g.quiet && g.n <= max) continue; // a handful of catalogue GETs from a hosting net is a visitor
    out.push(finding(fp('edge', g.kind === 'net' ? g.v : `ua=${g.v}`, g.ip), `${g.ip} matched ${g.kind === 'net' ? `listed net ${g.v}` : `listed user agent ${g.v}`}: ${g.n} request(s), e.g. ${g.reqs.map((r) => one(r, 80)).join(' | ')}`));
  }
  return out;
}

// --- (e) db-drift ---
const unq = (s) => String(s).replace(/"/g, '').replace(/^public\./i, '').toLowerCase();
/**
 * What the migrations leave standing: functions, triggers (table.name), policies (table.name) and roles,
 * replayed in file order so a later DROP removes what an earlier CREATE added. files: [{ name, sql }].
 */
function expectedFromMigrations(files) {
  const have = new Set();
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const id = '("?[\\w.]+"?)';
  for (const f of sorted) {
    const sql = f.sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
    const ev = [];
    const add = (re, fn) => { for (const m of sql.matchAll(re)) ev.push([m.index, () => fn(m)]); };
    add(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+${id}\\s*\\(`, 'gi'), (m) => have.add(`fn|${unq(m[1])}`));
    add(new RegExp(`create\\s+(?:or\\s+replace\\s+)?(?:constraint\\s+)?trigger\\s+${id}[\\s\\S]*?\\son\\s+${id}`, 'gi'), (m) => have.add(`trigger|${unq(m[2])}.${unq(m[1])}`));
    add(new RegExp(`create\\s+policy\\s+${id}\\s+on\\s+${id}`, 'gi'), (m) => have.add(`policy|${unq(m[2])}.${unq(m[1])}`));
    add(new RegExp(`create\\s+role\\s+${id}`, 'gi'), (m) => have.add(`role|${unq(m[1])}`));
    add(new RegExp(`drop\\s+function\\s+(?:if\\s+exists\\s+)?${id}`, 'gi'), (m) => have.delete(`fn|${unq(m[1])}`));
    add(new RegExp(`drop\\s+trigger\\s+(?:if\\s+exists\\s+)?${id}\\s+on\\s+${id}`, 'gi'), (m) => have.delete(`trigger|${unq(m[2])}.${unq(m[1])}`));
    add(new RegExp(`drop\\s+policy\\s+(?:if\\s+exists\\s+)?${id}\\s+on\\s+${id}`, 'gi'), (m) => have.delete(`policy|${unq(m[2])}.${unq(m[1])}`));
    add(new RegExp(`drop\\s+role\\s+(?:if\\s+exists\\s+)?${id}`, 'gi'), (m) => have.delete(`role|${unq(m[1])}`));
    add(new RegExp(`drop\\s+table\\s+(?:if\\s+exists\\s+)?${id}`, 'gi'), (m) => {
      const t = unq(m[1]);
      for (const x of [...have]) if (/^(trigger|policy)\|/.test(x) && x.split('|')[1].startsWith(`${t}.`)) have.delete(x);
    });
    ev.sort((a, b) => a[0] - b[0]).forEach((e) => e[1]());
  }
  return [...have].sort();
}
/** obs: { catalog: "kind|name" lines read from the catalog }; params: { expected: ["kind|name"], allow: ["kind|name"] }. */
function dbDriftFindings(obs, params) {
  const known = new Set([...((params && params.expected) || []), ...((params && params.allow) || [])].map((x) => String(x).toLowerCase()));
  if (!(params && Array.isArray(params.expected) && params.expected.length > 0)) throw new Error('db-drift: params.expected is empty; generate it with drift-expected.cjs from the migrations');
  const out = [];
  for (const l of lines(obs.catalog)) {
    const i = l.indexOf('|');
    const kind = l.slice(0, i);
    if (i < 0 || !['fn', 'trigger', 'policy', 'role'].includes(kind)) throw new Error(`db-drift: a catalog line is not "<fn|trigger|policy|role>|<name>": ${one(l, 80)}`);
    const name = l.slice(i + 1).toLowerCase();
    if (!known.has(`${kind}|${name}`)) out.push(finding(fp('drift', kind, name), `production has ${kind === 'fn' ? 'function' : kind} ${name}, which no migration creates`));
  }
  return dedupe(out);
}

const CHECKS = {
  'dependency-audit': dependencyAuditFindings,
  'secret-scan': secretScanFindings,
  'host-diff': hostDiffFindings,
  'edge-log': edgeLogFindings,
  'db-drift': dbDriftFindings,
};
function evaluate(check, obs, params) {
  const f = CHECKS[check];
  if (!f) throw new Error(`"${check}" is no security check; the checks are ${Object.keys(CHECKS).join(', ')}`);
  return f(obs, params || {});
}

// ---------- sandbox runtime ----------
async function read(ctx, name) {
  const r = await ctx.ops[name]();
  if (r.exitCode !== 0) throw new Error(`read ${name} exited ${r.exitCode}: ${one(r.stderr, 200)}`);
  return r.stdout;
}
async function observeInSandbox(ctx, check) {
  const p = ctx.params || {};
  const reads = p.reads || {};
  if (check === 'host-diff') {
    const names = { users: 'sec_users', authkeys: 'sec_authkeys', cron: 'sec_cron', units: 'sec_units', ports: 'sec_ports', containers: 'sec_containers', logins: 'sec_logins' };
    const obs = { host: p.host };
    if (!p.host) throw new Error('host-diff: params.host names the machine, as the findings name it');
    for (const [k, d] of Object.entries(names)) obs[k] = await read(ctx, reads[k] || d);
    return obs;
  }
  if (check === 'edge-log') {
    const names = p.logReads || ['edge_logs'];
    const all = [];
    for (const n of names) all.push(...(await read(ctx, n)).split('\n'));
    const got = await ctx.forge.get(`/api/projects/${ctx.projectId}/security/iocs?scope=log`);
    return { lines: all, iocs: got.iocs };
  }
  if (check === 'db-drift') return { catalog: await read(ctx, reads.catalog || 'db_catalog') };
  throw new Error(`${check} runs on a box with its tools (node security-checks.cjs ${check}), not in the sandbox: it executes a scanner, which a script cannot`);
}
async function runSandbox(ctx) {
  const p = ctx.params || {};
  const check = p.check;
  const obs = await observeInSandbox(ctx, check);
  const found = evaluate(check, obs, p);
  let state;
  try { state = ctx.state.get(); } catch { state = {}; }
  const { fresh, next } = freshAgainst(found, state, { learn: !!p.learn });
  for (const f of fresh.slice(0, 20)) {
    ctx.notify({ title: `${check}: ${one(f.summary, 120)}`, body: `${f.summary}\nfingerprint ${f.fingerprint}`, severity: 'high' });
  }
  for (const l of alertLines(check, fresh, found.length)) ctx.log(l);
  ctx.state.set(next);
  return { check, observed: found.length, fresh: fresh.length };
}

// ---------- box runtime ----------
function runCli(argv) {
  const cp = require('node:child_process');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const [check, ...rest] = argv;
  const opt = {};
  for (let i = 0; i < rest.length; i++) if (rest[i].startsWith('--')) opt[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true;
  const sh = (cmd, args, o) => cp.spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...o });
  const params = opt.params ? JSON.parse(fs.readFileSync(opt.params, 'utf8')) : {};
  const stateFile = opt.state || path.join(os.homedir(), '.cache', 'forge-security', `${check}.json`);
  const stateOf = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const keep = (s) => { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); };
  let obs, after = {};
  if (opt.input) obs = JSON.parse(fs.readFileSync(opt.input, 'utf8'));
  else if (check === 'dependency-audit') {
    const repo = opt.repo || '.';
    const branch = opt.branch || 'main';
    const f = sh('git', ['-C', repo, 'fetch', '-q', 'origin', branch]);
    if (f.status !== 0) throw new Error(`git fetch of ${branch} failed: ${one(f.stderr, 200)}`);
    const co = sh('git', ['-C', repo, 'checkout', '-q', '--detach', `origin/${branch}`]);
    if (co.status !== 0) throw new Error(`checkout of origin/${branch} failed (the repo is a dedicated clone of the default branch): ${one(co.stderr, 200)}`);
    obs = { audits: [] };
    const tools = [['package-lock.json', 'npm', ['audit', '--json']], ['pnpm-lock.yaml', 'pnpm', ['audit', '--json']], ['go.mod', 'govulncheck', ['-json', './...']], ['Cargo.lock', 'cargo', ['audit', '--json']]];
    for (const d of String(opt.dirs || '.').split(',')) {
      const dir = path.join(repo, d);
      for (const [file, kind, args] of tools) {
        if (!fs.existsSync(path.join(dir, file))) continue;
        const r = sh(kind === 'govulncheck' ? 'govulncheck' : kind, args, { cwd: dir });
        if (r.error || !r.stdout) throw new Error(`${kind} did not run in ${d}: ${r.error ? r.error.message : one(r.stderr, 200)}`);
        obs.audits.push({ kind, dir: d, output: r.stdout });
      }
    }
  } else if (check === 'secret-scan') {
    const repo = opt.repo || '.';
    const branch = opt.branch || 'main';
    const f = sh('git', ['-C', repo, 'fetch', '-q', 'origin', branch]);
    if (f.status !== 0) throw new Error(`git fetch of ${branch} failed: ${one(f.stderr, 200)}`);
    const head = sh('git', ['-C', repo, 'rev-parse', `origin/${branch}`]).stdout.trim();
    const last = stateOf().lastSha;
    const anc = last ? sh('git', ['-C', repo, 'merge-base', '--is-ancestor', last, head]).status === 0 : true;
    const range = scanRange(last, head, { initial: params.initial, lastIsAncestor: anc });
    if (range === null) return 0;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitleaks-'));
    const report = path.join(dir, 'r.json');
    const r = sh('gitleaks', ['git', repo, `--log-opts=${range}`, '--redact', '-f', 'json', '-r', report, '--exit-code', '0', '--no-banner']);
    if (r.error || r.status !== 0 || !fs.existsSync(report)) throw new Error(`gitleaks did not run (v8.19+ is needed for "gitleaks git"): ${r.error ? r.error.message : one(r.stderr, 200)}`);
    obs = { report: fs.readFileSync(report, 'utf8') };
    fs.rmSync(report);
    fs.rmdirSync(dir);
    after = { lastSha: head };
  } else throw new Error(`${check}: the sandbox reads this one through ctx.ops; on a box give its observation with --input <file.json>`);
  if (check === 'edge-log' && !obs.iocs && opt.project) {
    const r = sh(process.env.FORGE_RUNNER || 'forge-runner', ['api', `projects/${opt.project}/security/iocs?scope=log`]);
    if (r.status !== 0) throw new Error(`the IOC list could not be read: ${one(r.stderr || r.stdout, 200)}`);
    obs.iocs = JSON.parse(r.stdout).iocs;
  }
  const found = evaluate(check, obs, params);
  let fresh;
  let next = stateOf();
  if (opt.dry || !opt.project) {
    const d = freshAgainst(found, next, { learn: !!params.learn });
    fresh = d.fresh;
    next = { ...next, ...d.next };
  } else {
    const r = sh(process.env.FORGE_RUNNER || 'forge-runner', ['api', `projects/${opt.project}/security/findings/report`, '-X', 'POST', '-d', JSON.stringify({ check, findings: found })]);
    if (r.status !== 0) throw new Error(`the finding door refused the report: ${one(r.stdout || r.stderr, 300)}`);
    fresh = JSON.parse(r.stdout).fresh.map((x) => ({ fingerprint: x.fingerprint, summary: x.summary }));
  }
  for (const l of alertLines(check, fresh, found.length)) process.stdout.write(`${l}\n`);
  keep({ ...next, ...after });
  return fresh.length;
}

const core = { fp, hash, freshAgainst, alertLines, ipBig, parseNet, inNet, jsonStream, dependencyAuditFindings, scanRange, secretScanFindings, hostDiffFindings, parseEdgeLine, edgeLogFindings, expectedFromMigrations, dbDriftFindings, evaluate, CHECKS };

if (typeof ctx === 'undefined') {
  module.exports = core;
  if (require.main === module) {
    try { runCli(process.argv.slice(2)); } catch (e) { process.stderr.write(`security-checks: ${e.message}\n`); process.exitCode = 1; }
  }
  return;
}
return runSandbox(ctx);
