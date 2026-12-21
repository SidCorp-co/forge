import { RELEASE_TAG_CODES } from '@forge/contracts/releases';
import type { CoreGuide } from './types.js';

const codes = RELEASE_TAG_CODES.map((c) => `\`${c}\``).join(', ');

/** REQ-63 r7 BC-13..15: the tag a release puts on its commit before the deploy, and how a build reads it. */
export const RELEASE_TAGS_GUIDE: CoreGuide = {
  slug: 'release-tags',
  audience: 'agent',
  title: 'Release tags: how a build reads its release version',
  index: { gives: 'the v<version> tag on a release', when: 'a build or release reads its version' },
  summary:
    'Forge tags the commit a release names v<version> on the project source host before anything is deployed from it: the promotion merge, or the cut commit. How a project deployed outside Forge reads that version at build time with no redeploy, and what the release says when it could not tag.',
  version: 5,
  body: `## Release tags: how a build reads its release version

Forge puts the lightweight tag \`v<version>\` (release \`0.5.0\` → \`v0.5.0\`) on the commit a
release names, on the project's source host, before anything is deployed from it. Forge holds the
credential: the tag goes through the project's GitHub or GitLab binding, the same one its merges
take, and nothing is asked of a caller. A project deployed outside Forge reads its own release
version from that tag at build time, with no redeploy; it never stamps a version file or sets a tag
by hand.

### Which version
A cut takes the next version Forge decides; to wear one the owner named, send \`version\` on the
cut (\`POST /api/projects/:id/release-batches\` \`{ "issueIds": [...], "version": "1.15.0" }\`), refused
by name where another release wears it or it is not above the highest version the project claimed.

### Which commit, and when
- A promotion release: the promotion's merge commit, the moment Forge records it merged. Merged
  through Forge, that is the merge itself; already merged when the release is cut, the cut. Merged on
  the host, Forge writes nothing from the host's report: the master is owed the record and makes it
  with \`forge-runner api issues/<issueId>/merge-pull-request -X POST\`, which answers
  \`alreadyMerged\` and tags the merge. The operator deploys from that merge afterwards, so the build
  being deployed already carries its tag.
- Any other release: the commit its cut names, at the cut. A release run reports it with
  \`forge-runner release range\` right after pushing the release commit and before deploying it; a
  recorded release or landing names it in its record; a release that merges change requests names
  its last merge.
- A project whose production is deployed outside Forge (\`RELEASE_DEPLOYED_OUTSIDE\`) cuts no release,
  so no run owes the tag until the record is written, which is after the deploy, and a server door's
  deploy script reads \`v<version>\` first. Its master makes the tag with
  \`forge-runner api projects/<projectId>/release-tags -X POST -d '{"version":"1.144.0","commit":"<40-char sha>"}'\`:
  Forge puts \`v1.144.0\` on that commit through the project's source host binding, or answers
  \`present\` where it already stands there. A tag is never pushed by hand. It is refused by name for a
  version that is no release version (\`RELEASE_VERSION_SHAPE\`), one another release wears
  (\`RELEASE_TAG_VERSION_WORN\`) or that is not above the highest claimed (\`RELEASE_TAG_VERSION_BEHIND\`),
  a commit that is not a whole sha (\`RELEASE_TAG_COMMIT_SHAPE\`) or has not landed on the branch the
  deploy builds from (\`RELEASE_TAG_COMMIT_NOT_LANDED\`), a tag standing on another commit
  (\`RELEASE_TAG_CONFLICT\`), and a project that is not deployed outside Forge
  (\`RELEASE_TAG_NOT_DEPLOYED_OUTSIDE\`, naming the cut or record door to use).
- Each release is tagged once: the first commit named is the one tagged, and a later one never
  re-aims it. A release that ends without shipping keeps its tag, and its next attempt takes a new
  version rather than wearing that one again.
- The host is asked just after the commit is known, by Forge's outbox, so a build that starts the
  instant the merge lands may run before the tag exists. A build that must carry the version runs on
  the tag: GitHub Actions \`on: push: tags: ['v*']\` reads \`$GITHUB_REF_NAME\`; GitLab CI
  \`rules: - if: $CI_COMMIT_TAG\` reads \`$CI_COMMIT_TAG\`. Any other build reads it from git at the
  commit it builds: \`git fetch --tags && git describe --tags --exact-match HEAD\`, which fails where
  the commit carries no tag yet, rather than answering an older one.

### A criterion only production can show
A release in a project that names a testing environment waits on its judge to judge each carried
criterion there. A criterion that environment cannot show (live traffic, a build staging does not
serve) is recorded by its issue's agent as judged after the release: a \`decision\` on the issue,
\`POST /api/issues/:id/events\` (body \`contract: 1\`, \`kind: 'decision'\`), with \`why\` and \`judged-after-release: <criterion number(s)>\`. A
number the issue holds no live criterion for, or a mark with no \`why\`, is refused
\`EVENT_AFTER_RELEASE_INVALID\`. Once every criterion still open is so recorded, the release's wait
names its approver and no longer the master, so \`driver_idle\` has nothing of the master's to repeat;
a criterion with a verdict stands on it, and one recorded this way and then judged reads by its verdict.

### Idempotent, and never moved
- Tagging again a release whose tag already stands on its commit writes nothing.
- A tag of that name already on another commit is refused \`RELEASE_TAG_CONFLICT\`, naming that
  commit, and Forge never moves it: delete or rename the tag on the host if it is wrong.

### What the release says
The release page shows the tag beside the release's status: Pending while the host is asked, then
the tag's name. Where there is none, it says why, by one of ${codes}, and the developer view gives
the sentence. A host that failed is asked again by itself, with backoff, for some hours; past that
its delivery is kept dead, and a platform admin replays it (\`GET /api/admin/outbox/dead\`,
\`POST /api/admin/outbox/deliveries/:did/replay\`).

### Merging a release
- A release merges its request only at the head its approval names (\`evidence.commit\`), or
  the head it was cut at. Core pins it; a \`headSha\` you send cannot move it.
- A request whose head moved is refused \`RELEASE_MERGE_HEAD_MOVED\`, naming both heads and the
  commits between. Abort and cut again, or have the new head approved.
- Before it merges, and after a merge the host never confirmed, Forge asks whether the target
  already holds the head. One that does answers \`alreadyMerged: true\` with the commit found
  there, so a retry never merges twice, whatever state the request reads.

### What the binding needs
- GitHub: the App's \`contents: write\`, which merging already asks.
- GitLab: a token whose role may create tags; a protected tag pattern covering \`v*\` needs the role
  that protection names.`,
};
