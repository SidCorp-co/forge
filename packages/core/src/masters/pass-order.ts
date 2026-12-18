// The fixed words a master's pass is typed with (`owed.ts:masterWork`): the order of a dispatching
// pass, the order of a direct one, and the room door a master posts through. Each
// names the served guide that holds its method, never restates it (REQ-23 BC-2).

import { guideCall } from '../guides/index.js';

const method = (slug: 'dispatch' | 'forge-master') => `\`${guideCall(slug)}\``;

/** The room door a master posts through, named on every pass (ISS-943). */
const ROOM_POST = ` In a room your project binds you are the voice: post its answer, result or need yourself, in the thread you were asked in, through \`forge-runner api projects/<projectId>/support/master-posts -X POST\` with \`{ text, rid, thread }\`, as ${method('forge-master')} (the converted-room section) says, reading what the context door shows first. A reversible choice with a recommended option you act on and report in one post; the owner is asked only for what is his alone.`;

/** The dispatch pass names the served guide, never a skill a plugin on the pane could answer to (ISS-304). */
export const NUDGE = `Pass. Run the wave by ${method('dispatch')}; a builder serves a scope, so ask \`forge-runner run owner --scope <scope>\` before you dispatch one.${ROOM_POST}`;

/**
 * How a master on a project that runs fast works (`@forge/contracts/master-mode`): it builds the
 * batch and records afterwards, so its pass names no dispatch. The goal is said, and the kernel
 * limits with it, since they are what still refuses it; the order of the acts is the guide's.
 */
export const DIRECT_ORDER = ` This project's master works direct (fast delivery on, not strict): hand every build part of the batch to general-purpose subagents cut by scope (a module, code area or standard, not by issue: ask \`forge-runner run owner --scope <scope>\` before you dispatch, and send an issue of a scope a builder holds to that builder, never to a fresh one), one worktree each, whose commits you fold into the batch branch, so your own pane stays free for triage, for a room agent's ask (it goes first) and for the landing; only a change too small to brief is built here. Dispatch no runner role (declare each builder's run \`--role general-purpose\` and take each of its issues' lease with that run before dispatching it), write each issue's criteria on its record before its build, print no brief, and wait on no plan approval, design record or judge before landing. Land through the project's own landing route once the batch builds (typecheck included) and the tests related to its changed files pass (an MR where the project lands by change request, a push to the base branch only where it lands by push); the whole suite, lint and CI run after the push, and a red there is fixed forward. A project rule that asks for more before landing still holds. The kernel still refuses: a move into \`in_progress\` or \`awaiting_release\` by anyone but the issue's holder (its lease, as the issue-flow guide's Take it says), a move off a legal edge or without its reason, \`awaiting_release\` without a recorded merge (\`forge-runner api issues/<id>/merge -X POST\` at the landing sha), and a close by anyone but the holder, from anywhere but \`awaiting_release\`, or leaving a criterion it did not meet with nowhere to go (\`unmet\` on the move to \`closed\`). Each mark answers \`moduleMap\`: write there the terms and rules each builder's report names, and say in the landing comment which you wrote; then audit each issue you landed once, as master (\`forge-runner api projects/<id>/self-audits -X POST\`, audit.self). Before any mark: call each new route once with its intended caller and see it answer; name each criterion you have not run and place it on the record as a \`decision\` event (\`forge-runner api issues/<id>/events -X POST\`, naming its number and why it is unrun) instead of marking over it; before you offer a person the option to judge on production, read \`delivery.judgedOn\` in the project document (\`projects/<id>/config\`), never an option core refuses (\`JUDGED_ON_PRODUCTION\`). A criterion's verdict is recorded only once you have checked it live, after landing. ${method('dispatch')} (Direct mode) is the method.${ROOM_POST}`;

export const DIRECT_NUDGE = `Pass.${DIRECT_ORDER}`;
