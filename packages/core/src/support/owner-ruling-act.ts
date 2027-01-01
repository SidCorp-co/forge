// A project admin's ruling for a production act, given in a room and recorded on the issue as his
// (REQ-80 BC-11, ISS-1431): the owner's spoken order in adminhub-fe ISS-164 to set a protected key had
// no way to become the ruling a run reads, since an agent-written decision is no ruling by design. Who said
// it is the chat server's record of his message (`owner-forge-act.ts:ownerOfMessage`), never the
// session's word; his own account must hold project.admin, as `variables-rules.ts:rulingRead` asks of
// a ruling's writer. The record is the issue events door's own `decision` (`writeScreenedRecordEvent`),
// written by him as a person with his message quoted in `why`, so the run's read counts it exactly as
// one he wrote on the issue page. It is refused, nothing recorded, for an environment that is not one
// of the project's production-tier ones and for an issue no ruling can hold on (closed or dropped).

import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { RULING_ENVIRONMENT_FIELD } from '@forge/contracts/record-events';
import type { SupportForgeActRequest } from '@forge/contracts/support-channel';
import { listIssues, writeScreenedRecordEvent } from '../issues/index.js';
import { FORGE_RECORD_FIELD_BUDGET } from '../messaging/forge-record.js';
import { actorFor, permissionRefusalFor, projectResource } from '../permissions/index.js';
import { declaredEnvironments } from '../project-config/index.js';
import { namesRuling } from './names-the-act.js';
import type { OpsOutcome } from './ops-types.js';
import { no } from './outcome.js';

/**
 * The reason a ruling act records, held to the record field's budget (ISS-1828): the `why` of a
 * `decision` record is refused past `FORGE_RECORD_FIELD_BUDGET`, so his message is quoted trimmed to
 * what is left after the agent's reason and the citation (message, thread, group), which are never
 * cut. Where those two alone pass the budget, the act is refused by name on the reason, saying how
 * many characters to cut, and nothing is recorded. Only the two ruling acts take this; the other
 * acts' reasons keep their own limits.
 */
export function rulingReasonOf(
  rid: string,
  input: SupportForgeActRequest,
  said: { author: string | null; authorKey: string },
  quotedText: string,
  byMaster = false,
): OpsOutcome<string> {
  const who = said.author ? `@${said.author}` : `account ${said.authorKey}`;
  const lead = input.reason ? `${input.reason.trim()}. ` : '';
  const recorder = byMaster ? ', recorded by master-rulings for the voiced room' : '';
  const cite = `${who} asked for it in the room, message ${input.message} in thread ${input.thread} of group ${rid}${recorder}`;
  const room_ = FORGE_RECORD_FIELD_BUDGET - [...`${lead}${cite}`].length;
  if (room_ < 0) {
    return no(
      'SUPPORT_RULING_REASON_TOO_LONG',
      '/reason',
      `the reason leaves no room for the citation of his message in the ruling's \`why\` (${FORGE_RECORD_FIELD_BUDGET} characters, the citation takes ${[...cite].length}): cut ${-room_} characters from \`reason\`, or leave it out. Nothing was recorded`,
    );
  }
  const words = [...quotedText];
  // `: ""` takes four characters; a quote that cannot carry one word is left out, the citation naming it
  const fit = room_ - 4;
  const quote =
    words.length <= fit ? words.join('') : fit >= 2 ? `${words.slice(0, fit - 1).join('')}…` : '';
  return { ok: true, value: `${lead}${cite}${quote ? `: "${quote}"` : ''}` };
}

export type RulingWords = { text: string; who: string };

function notTheAct(input: SupportForgeActRequest, heard: RulingWords | undefined) {
  if (!heard || !input.ruling || namesRuling(heard.text, input.ruling)) return null;
  return no<never>(
    'SUPPORT_RULING_MESSAGE_NOT_THE_ACT',
    '/message',
    `${input.message} names neither the environment \`${input.ruling.environment}\` nor the act (${input.ruling.act}) in ${heard.who}'s own words, so it is no ruling for it: ask them in the room for their word naming the act, then cite that message. Nothing was recorded`,
  );
}

/** Record his ruling on `input.item` as `at.userId`, a person, its `why` quoting his message. */
export async function recordProductionRuling(
  input: SupportForgeActRequest,
  why: string | undefined,
  at: { projectId: string; userId: string },
  heard?: RulingWords,
): Promise<OpsOutcome<{ key: string; recorded: string }>> {
  const ruling = input.ruling;
  if (!ruling)
    throw new Error('owner-ruling-act: issue.rule_production reached its write with no ruling');
  const refused = await permissionRefusalFor(
    actorFor(at.userId),
    'project.admin',
    projectResource(at.projectId),
    'giving a ruling for a production act',
  );
  if (refused) {
    return {
      ok: false,
      refusals: [
        {
          code: refused.code,
          path: '/act',
          detail: `${refused.detail}. A ruling for a production act is a project admin's: nothing was recorded; tell them one of the project's admins gives it, here or on the issue's page`,
        },
      ],
    };
  }
  const environments = await declaredEnvironments(at.projectId);
  const production = environments.filter((e) => e.tier === 'production').map((e) => e.name);
  const named = environments.find((e) => e.name === ruling.environment);
  if (named?.tier !== 'production') {
    return no(
      'SUPPORT_RULING_NOT_PRODUCTION',
      '/ruling/environment',
      `\`${ruling.environment}\` is ${named ? `a ${named.tier}-tier environment of this project` : 'no environment this project declares'}, and a ruling opens only a production-tier one's protected variables: ${production.length > 0 ? `name ${production.map((n) => `\`${n}\``).join(' or ')}` : 'this project declares none, so there is nothing to rule on'}. Nothing was recorded`,
    );
  }
  const listed = await listIssues(
    at.projectId,
    { key: input.item },
    { sort: 'updatedAt:desc', limit: 1, offset: 0 },
  );
  if (!listed.ok) {
    return no(
      'OPS_ISSUE_UNKNOWN',
      '/item',
      `${listed.message.replace(/\.?$/, '.')} Nothing was recorded`,
    );
  }
  const issue = listed.rows[0];
  if (!issue) {
    return no(
      'OPS_ISSUE_UNKNOWN',
      '/item',
      `this project holds no issue ${input.item}. Nothing was recorded`,
    );
  }
  if ((ISSUE_TERMINAL_STATUSES as readonly string[]).includes(issue.status)) {
    return no(
      'SUPPORT_RULING_ISSUE_CLOSED',
      '/item',
      `${input.item} is ${issue.status}, and a ruling holds only while its issue is open: rule on the open issue the run works. Nothing was recorded`,
    );
  }
  const wrongWord = notTheAct(input, heard);
  if (wrongWord) return wrongWord;
  const event = await writeScreenedRecordEvent({
    projectId: at.projectId,
    issueId: issue.id,
    // his own word from his own message: a person's ruling, never the agent that relayed it
    actor: { type: 'user', id: at.userId, agency: 'human' },
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: ruling.act },
      { key: RULING_ENVIRONMENT_FIELD, value: named.name },
      ...(why ? [{ key: 'why', value: why }] : []),
    ],
  });
  return {
    ok: true,
    value: {
      key: input.item,
      recorded: `his ruling for ${named.name} on ${input.item}, decision ${event.id}: a run working ${input.item} reads ${named.name}'s protected variables while it is open`,
    },
  };
}

/**
 * His ruling for an act on a NON-production environment, recorded on the issue as his decision
 * (ISS-1503, REQ-109 BC-1, FB-886): the owner's plain word in a room to run a real sync on staging
 * had no act, so it reached the master only as a room agent's relay, which a master rightly does not
 * take as his word. The record is the same `decision` `recordProductionRuling` writes, by him as a
 * person with his message quoted in `why`, but it names the environment inside the decision text and
 * never in the `production` field, which a run's read of protected variables counts as a ruling. A
 * production-tier environment is refused by name, issue.rule_production being the door for it.
 */
export async function recordIssueRuling(
  input: SupportForgeActRequest,
  why: string | undefined,
  at: { projectId: string; userId: string },
  heard?: RulingWords,
): Promise<OpsOutcome<{ key: string; recorded: string }>> {
  const ruling = input.ruling;
  if (!ruling) throw new Error('owner-ruling-act: issue.rule reached its write with no ruling');
  const refused = await permissionRefusalFor(
    actorFor(at.userId),
    'project.write',
    projectResource(at.projectId),
    'giving a ruling on an issue',
  );
  if (refused) {
    return {
      ok: false,
      refusals: [{ code: refused.code, path: '/act', detail: refused.detail }],
    };
  }
  const environments = await declaredEnvironments(at.projectId);
  const named = environments.find((e) => e.name === ruling.environment);
  if (named?.tier === 'production') {
    return no(
      'SUPPORT_RULING_ENVIRONMENT_IS_PRODUCTION',
      '/ruling/environment',
      `\`${ruling.environment}\` is a production-tier environment of this project, and issue.rule records a ruling for an act on one that is not: use act issue.rule_production for a production act. Nothing was recorded`,
    );
  }
  if (!named) {
    const declared = environments.map((e) => `\`${e.name}\``).join(', ');
    return no(
      'SUPPORT_RULING_ENVIRONMENT_UNKNOWN',
      '/ruling/environment',
      `\`${ruling.environment}\` is no environment this project declares${declared ? `; name one of ${declared}` : ''}. Nothing was recorded`,
    );
  }
  const listed = await listIssues(
    at.projectId,
    { key: input.item },
    { sort: 'updatedAt:desc', limit: 1, offset: 0 },
  );
  if (!listed.ok) {
    return no(
      'OPS_ISSUE_UNKNOWN',
      '/item',
      `${listed.message.replace(/\.?$/, '.')} Nothing was recorded`,
    );
  }
  const issue = listed.rows[0];
  if (!issue) {
    return no(
      'OPS_ISSUE_UNKNOWN',
      '/item',
      `this project holds no issue ${input.item}. Nothing was recorded`,
    );
  }
  if ((ISSUE_TERMINAL_STATUSES as readonly string[]).includes(issue.status)) {
    return no(
      'SUPPORT_RULING_ISSUE_CLOSED',
      '/item',
      `${input.item} is ${issue.status}, and a ruling holds only while its issue is open: rule on the open issue the work is on. Nothing was recorded`,
    );
  }
  const wrongWord = notTheAct(input, heard);
  if (wrongWord) return wrongWord;
  const event = await writeScreenedRecordEvent({
    projectId: at.projectId,
    issueId: issue.id,
    actor: { type: 'user', id: at.userId, agency: 'human' },
    kind: 'decision',
    contract: 1,
    fields: [
      { key: 'decision', value: `${ruling.act} (on ${named.name})` },
      ...(why ? [{ key: 'why', value: why }] : []),
    ],
  });
  return {
    ok: true,
    value: {
      key: input.item,
      recorded: `his ruling for ${named.name} on ${input.item}, decision ${event.id}: it stands on the issue as his own word`,
    },
  };
}
