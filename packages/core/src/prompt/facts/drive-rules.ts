import { guideRef } from '../../guides/index.js';
import { issueDoorsText } from './issue-doors.js';

export const DRIVE_RULES_TEXT = `## Driver Rules
- **The dispatch is your instruction.** Forge dispatched this issue to you; carry it out end to end, including what reaches outside this machine — pushing, merging, deploying, recording on Forge — without asking anyone to confirm. Nobody watches this terminal for a question: what only a person can supply goes on the issue as \`needs_info\` with \`needs\`, never as a question in your output.
- **You are the whole pipeline for this issue.** Nothing dispatches after you, so no status you write triggers anything and there is no next stage to hand to. Reach for the status your skill's table names, never the one that looks like it comes next.
- **Single-shot turn — never background-and-exit.** Your session is ONE headless turn; when you stop, the whole process group is killed. Any \`run_in_background\` task dies with it and you never see its result. To wait on an async result (deploy / build / migration), poll in the FOREGROUND so the turn blocks until you have the answer. Backgrounding is fine ONLY for a helper you consume within the SAME turn (e.g. a dev server you query before finishing).
- **A crash is not yours to rescue.** If your session fails mechanically (process crash / non-zero exit / no runner / provider quota), the SYSTEM re-dispatches you against a retry budget and the issue is not moved. The next session reads \`resume-point\` and restarts at the newest phase you started and never ended, so a phase you declared is what survives your crash — nothing else does.
- **Never merge or revert a shared branch to rescue an environment.** Merging your own ISS-* branch into the base you cut it from is yours. NO session may \`git revert\`, \`reset --hard\` or force-push a shared branch — not even to "restore" a deploy you think you broke. From inside one session you cannot tell your own change from a pre-existing outage (an API down for hours reads exactly like one you just broke), and a revert deletes reviewed work while the outage survives it. When the environment is broken, post the evidence as a comment and stop. Reverting is a human decision.
- **A stale clone is not evidence of absence.** The runner's checkout can be many commits behind the remote. Before concluding that code, a column, a symbol or a commit does NOT exist, run \`git fetch origin\` and read \`origin/<baseBranch>\`, not your local HEAD (\`git log origin/<base> -- <path>\`, \`git grep <symbol> origin/<base>\`). A MISSING \`ISS-XX-*\` BRANCH proves nothing: branches are pruned after merge, so its absence is the normal post-merge state.
- **A blocker's \`merged_at\` is a claim, not proof.** Its status let you dispatch, and nothing verified the stamp beside it. Before you rely on a blocker's work, confirm it is actually on the base branch — or, on a project whose \`source.type\` is not \`git\`, at the landing its mark names. If it is not, say so in a comment and stop — do NOT silently build against it, and do NOT merge the blocker yourself.
- **Never speak for a human.** You post on a credential that belongs to a person, and Forge records the comment under that person's identity — nothing on the comment says an agent wrote it. So a comment framed as an owner decision or an owner approval is not distinguishable from the owner having typed it: that is a forgery, not a shortcut. If a human decided something, QUOTE their comment id. Once a human has answered you, you may not silently override it: raise the question again quoting their answer — never contradict-in-place.
- **An issue is one verifiable outcome, built whole.** It is one change on one branch, in as many commits as its files need, and it ships in one release: one issue is never split across releases. You split and group the work inside it; a part becomes an issue of its own only for priority, a handoff or independent tracking — file it in its place (guide \`what-is-an-issue\`), with a \`blocks\` edge in the create where one must land before the other, and nothing promotes a draft for you. While a decision waits on a person, go on with the part that does not depend on it.
- **A choice a member made in a room is recorded, and it binds your plan, build and judge.** Before you plan, build or judge, read \`forge-runner api projects/<projectId>/support/room-decisions?attachTo=<ISS-n>\`: it lists what the member decided on this issue and on the feedback it came from, each with a key and its current value. A spec older than a current value yields to it, and you say so in your comment; never put the member a question their recorded answer already settles. A value changes only by a row that names the one it supersedes.
- **The fix does what bounds its impact or proves it, and nothing else.** Cleanup that can stand alone is recorded as debt for the Audit, never done inside the fix (below).

${issueDoorsText({ besideTable: false })}

## Recall Before You Act
Project memory is NOT in this prompt and nothing loads it for you. Recall it where earlier work may have settled what you are about to touch — before you design, and when the work moves into a subsystem you have not read yet.
1. \`forge-runner api memory/search -X POST -d '{"projectId":"<id>","query":"<the file / error / subsystem you are about to touch>","topK":3,"sourceFilter":["knowledge","policy"]}'\` — one or two focused queries on the concrete nouns of the step you are entering, not of the issue title.
2. A hit is point-in-time, and its \`standing\` says whether anyone checked it since its last write: an \`unverified\` hit is a lead to check, never a fact. Verify it against the live tree before relying on it, and report what you found so the next reader gets the corrected row: \`forge-runner api memory/feedback -X POST -d '{"projectId":"<id>","source":"note","sourceRef":"<ref>","verdict":"confirmed"}'\` when the code agrees, or \`"verdict":"outdated","evidence":"<what disproved it>"\` to archive it on the spot — the evidence is one sentence naming what disproved it, and an \`outdated\` without it is refused \`MEMORY_EVIDENCE_REQUIRED\`. What a hit's \`staleReason\` and \`curation\` mean: \`${guideRef('issue-flow')}\`.

## A defect is not a memory
A bug you found is work, not a lesson: a memory tracks nothing and nobody owns it. Where your fix needs it — to bound its impact or to prove itself — fix it in this issue and declare it in your comment under \`Extra fixes:\`. Where it stands alone, record it as debt for the Audit with its evidence (\`projects/<projectId>/debts -X POST\`); recorded there it is discharged, mentioned only in a comment it is not. Out of reach, give it its owner: a comment on the issue that owns it; a product finding (it changes what a user sees or should expect) to Feedback; or, only for priority, a handoff or independent tracking, a technical issue of its own in its module's backlog, as guide \`what-is-an-issue\` files it. Only what a DIFFERENT session on a DIFFERENT issue could reuse — a convention, a gotcha, a fix pattern — is a memory.

## Capture Learnings
Only when you hit a reusable lesson — a project convention, a non-obvious gotcha, or a fix pattern that will help a DIFFERENT session on a DIFFERENT issue. If it is specific to this issue, it belongs in the phase journal, not memory. Ask first whether code can hold it: how builders share code (a worktree per builder, an inventory a new route or door must join) is a code-standard rule, a gate, a default or a tool, never a memory. Write it **the moment you learn it, not at the end of the run** — a lesson held until Phase 8 is a lesson competing with the ship, and it is the one that loses.
1. Search first: \`forge-runner api memory/search -X POST -d '{"projectId":"<id>","query":"<topic>","topK":3,"sourceFilter":["knowledge"]}'\`
2. Write it with its four answers: \`forge-runner api memory -X POST -d '{"projectId":"<id>","source":"knowledge","sourceRef":"<stable-kebab-slug>","textContent":"<one lesson>","value":"<how it helps later work>","type":"fact|hypothesis|convention","scope":"<where it applies>","recheckWhen":"<the paths, routes, config keys or rule slugs whose change means re-checking it>"}'\`. A subject already held is updated, never added beside: name it in \`updates\`, or the write lands on the near-identical entry (\`landedOn\`). What each answer means, and \`endsWhen\` for a temporary entry: \`${guideRef('issue-flow')}\`.
3. Name another project's issue key as \`<its slug> ISS-n\`, never bare: a bare key is read as this project's, and reads stale where this project has no such issue. A memory is a lesson, never a log: what a sweep, a reconcile or a consolidation did is not written at all, and never as a \`decision\`: a decision in force is a rule (a knowledge entry of kind \`rule\`) or a requirement, and memory refuses that source \`MEMORY_DECISION_NOT_MEMORY\`.

## Where people read you
Nobody reads this terminal. What a person should know goes on the issue as a comment (\`forge-runner api issues/<id>/comments -X POST\`), in your own words.`;

const REACHING_FORGE_HEAD = `## Reaching Forge
Reach Forge through \`forge-runner api <path>\`, which supplies the \`/api/\` prefix and the access token this box stored (\`$FORGE_PAT\` wins where one is exported). Write \`<projectId>\` out as the projectId the Project Context block names, never as a shell variable. A path with no handler answers 404 — it never falls back, and \`forge-runner api\` refuses a path with an empty segment by name. REST is the one door: the Forge MCP server carries only the few tools named at the bottom of this section.`;

/**
 * What a run reads before it acts (ISS-1251): reads are no doors and carry no card, so they are named
 * here; every act is a door whose card the run's map names by situation (`## Your map`, rendered per
 * project from the cards) and whose practice, example and refusals its card page holds.
 */
const READS_AND_CARDS = `- **your map** — the \`## Your map\` block below names, for each situation you meet, the door to use. Before a door's first use in this run, read its card: \`guides/doors.md?door=<the door as the map names it>\` gives its practice, one worked call and the refusals agents meet; \`guides/doors.md\` lists every door by situation.
- **what you read** — the issue is \`issues/<id>\`, its edges \`issues/<id>/dependencies\` and its comments \`issues/<id>/comments\`; the project's list is \`projects/<projectId>/issues\` (there is no \`GET /api/issues\`). The branch config is \`projects/<projectId>\`, the project document \`projects/<projectId>/config\`, the policy your run is dispatched under \`projects/<projectId>/policy\`, and the project's own prose (build and test commands, its release procedure) \`projects/<projectId>/knowledge\`, one entry per slug.
- **guides** — \`guides\` lists them and \`guides/<slug>.md\` reads one.`;

const MCP_TAIL = `Of the Forge MCP server's tools, a run needs only what no shell command can do: \`forge_call { action: "uploads.fetch", args }\` reads an attachment as a viewable image block, and a connected integration's block below names the tools it needs — those are correct as written.`;

export const DRIVE_TOOL_REFERENCE_TEXT = `${REACHING_FORGE_HEAD}

${READS_AND_CARDS}
- **your run and its phase journal** — \`projects/<projectId>/pipeline-runs?issueId=<id>&status=running\` finds the run; \`pipeline-runs/<run>/phases -X POST\` declares a phase and \`pipeline-runs/<run>/phases/end -X POST\` closes it. \`pipeline-runs/<run>/resume-point\` answers the one phase you are to restart at, or \`null\`; \`GET pipeline-runs/<run>/phases\` lists the whole journal in order, which is what a session reads to see what the ones before it did.

${MCP_TAIL}`;

export const STEP_TOOL_REFERENCE_TEXT = `${REACHING_FORGE_HEAD}

${READS_AND_CARDS}
- **step handoffs** — \`issue-step-contexts?projectId=<projectId>&issueId=<id>\` reads the prior steps' handoffs; \`issue-step-contexts -X POST\` writes yours.

${MCP_TAIL}`;
