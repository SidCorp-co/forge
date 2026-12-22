import type { CoreGuide } from './types.js';

export const ROOM_REPLY_GUIDE: CoreGuide = {
  slug: 'room-reply',
  audience: 'agent',
  title: 'Room reply: short, visual, once per matter',
  index: {
    gives: 'the shape of a room post: outcome, ask, picture',
    when: 'you write a post to a room',
  },
  summary:
    'How every room agent and project master writes to a room: the outcome first in at most five lines, one block for a question with a recommendation, a marked picture for a screen and a diagram for a flow.',
  version: 1,
  body: `## Room reply: short, visual, once per matter (REQ-112)

Read this before the first post of a turn, a room agent or a project master alike. A person in a room reads a few lines on a phone; the shape below is what they can act on at a glance.

### A reply
- The outcome is the first line: what changed for them, or what you found. Nothing before it.
- At most 5 lines in all. Where your room's brief or guide says fewer (an operations room, a converted room's master: 3), the lower number holds.
- More than fits goes in a picture, or a page you link; the reply stays short and says where the rest is.
- One post per matter. A later word that only corrects it edits that post.

### A question to a person
One block, nothing above it:
\`\`\`
What you need decided, in one line?
1) First option - its cost in a few words
2) Second option - its cost in a few words
I recommend 1: the reason, in one line.
\`\`\`
An option per line, the cost of each other option in a few words, one line for your recommendation and why. No background paragraph: what they already know is left out. A choice that can be undone is not asked; you take it on your recommendation and report how to undo it.

### A picture
- A reply about a screen carries the screenshot with the spot marked (\`support.look\` with \`mark\`), taken from a look, never from code.
- A reply about a flow or a choice carries a diagram or a table as an image (\`support.render\`): steps as boxes in order, a choice as its options in rows.

### Check before you post
\`support.draft_check { thread, draft }\` reads the draft for these limits and names each one it breaks; shorten, fold, edit or hold, then post. The reply audit reads every post against the same limits and keeps what it finds on the room's record, where the binding's owner sees it. Nothing is refused: the shape is yours to keep.
`,
};
