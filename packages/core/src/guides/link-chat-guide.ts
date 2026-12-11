import type { CoreGuide } from './types.js';

export const LINK_CHAT_GUIDE: CoreGuide = {
  slug: 'link-chat-account',
  audience: 'agent',
  title: 'Linking a chat account to a Forge account',
  index: { gives: 'linking a Rocket.Chat account', when: 'a person asks to link chat' },
  summary:
    'Who can link a Rocket.Chat account to a Forge user, the steps, what the person sees, how to check it worked, and what to tell them when it fails.',
  version: 4,
  body: `## Linking a chat account to a Forge account

A link says "this chat account is this Forge user". Until it exists, what a person answers in the
chat (a master's question, an act run as them) cannot be recorded as theirs. The owner's cited
answer to a Forge question is kept meanwhile, and recorded as his once the link exists.

### Who can link
- **The person themself**, on the link page: a Forge user with write access to the project and a
  verified email, the same address their chat account reports. An administrator cannot confirm it
  for them (\`SPEAKER_NOT_THE_TARGET\`): the link carries the mapped user's own authority.
- **A project admin, by naming it**, where the chat account reports no address:
  \`POST /api/projects/:id/speaker-links/named { source, externalId, userId, reason }\`. The admin
  names the Forge account by its id and says why; the naming holds in that project only, and is
  undone with \`DELETE /api/projects/:id/speaker-links/named/:namingId { reason }\`. Nothing is ever
  matched from a name.
- **An instance admin, once for every project**:
  \`POST /api/speaker-links/named { readThrough, source, externalId, userId, reason }\`, where
  \`readThrough\` is a project bound to that chat server. A project's own naming comes first in that
  project. The person still acts only where their own role allows. Undone with
  \`DELETE /api/speaker-links/named/:namingId { reason }\`.

### The owner the binding names
Never hand him the page, and never ask him to link anything or to change his chat profile. Where
his answer is refused \`SUPPORT_ANSWER_NOT_THE_OWNER\` because his account is no Forge account,
it is kept: react to his message, post nothing yet, and speak once when it takes effect, or once to
him, naming the setup step his admins must take. The refusal names the admins. Once his account is named or linked, you are told which kept answers were recorded.

Where the binding names no owner, the question's own wait says who owes it: the project's writers,
by name. A writer whose chat account is linked answers by citing their own message, and it is
recorded as theirs. Anyone else is refused \`SUPPORT_ANSWER_NOT_THE_OWNER\` naming who the question
waits on and the step that gives the room an owner: a project admin sets \`grants.owner\` in Project
settings → Integrations → Rocket.Chat. A writer whose chat account is no Forge account yet is not
kept: that same refusal names the admin naming step. Never ask the person to set either up.

### A decider needs no link
A person who decides an act (a release's go or hold, a requirement's acceptance, an issue's reopen
or move) needs no Forge account. Where a project admin declared them by chat identity, their word in
the project's room decides it as theirs. Refused \`SUPPORT_DECIDER_NOT_DECLARED\`, ask the owner
once, as a yes or no, whether to declare them for that act. Never ask anyone to link, invite or make
an account for a decider, and never hand a decider this page for their decision.

### Steps for a member
1. Call \`support.link { thread, member }\` for the person (\`member\` is their \`from.id\`; they must
   have written in that thread). \`{ linked: true }\` means there is nothing to do.
2. Otherwise you are handed a page address. Give it to the person in your own words. Do not paste
   a password or code: none exists.
3. They open it, signed in to Forge with the **same email address** their chat account reports.
   Signed out, the page asks them to sign in and then to reopen it.
4. The page shows their chat name and server, the address the chat reports, and the Forge address
   they are signed in as. They press the confirm button.

### What the person sees
A page titled "Link your chat account" and then "Chat account linked". If the two addresses do not
match exactly, the button is replaced by a notice saying so; confirming is then impossible.
You are told once it is linked; say so in the thread if they were waiting. Nothing is posted for you.

### Check it worked
Call \`support.link { thread, member }\` again: \`{ linked: true }\`. An answer of theirs refused
before and not kept can be cited again with \`support.answer_question\`. The REST pair behind the
page is \`POST /api/projects/:id/speaker-links/proposals\` (who the candidates are) and
\`POST /api/projects/:id/speaker-links\` (confirm), both as the person being linked.

### If this fails
- \`SPEAKER_EMAIL_ABSENT\`: the chat account reports no email. A project admin names their account
  instead; route it to the project's admins with \`support.route\` where nobody has.
- \`SPEAKER_ADDRESS_DIFFERS\` or \`SPEAKER_NOT_THE_TARGET\`: the chat address and their Forge address
  are not the same (same domain too, not only the part before @). A project admin can name the
  account instead.
- \`SPEAKER_ALREADY_LINKED\`: that chat account already belongs to a Forge user, possibly another,
  or a naming already stands. A naming is undone by an admin; a person's own link has no unlink door.
- \`SPEAKER_NAMED_NOT_A_MEMBER\`: the named Forge account holds no write on the project, or is no
  person.
- \`SUPPORT_ANSWER_NOT_THE_OWNER\` naming no role: the owner's account is named, but holds no role
  in that question's project. Route it to the project's admins; never ask him.
- No address was handed (the person never wrote in the thread): ask them to write there first.
- Known gap: a person cannot start a link themself. The page address comes only from you (the
  \`link\` act) or from a refusal that names it. If you cannot give it, say that plainly and route it
  with \`support.route\` to forge; do not invent another way.`,
};
