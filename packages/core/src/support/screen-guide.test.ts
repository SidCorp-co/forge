import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE } from '../guides/dispatch-guide.js';
import { ROOM_AGENT_GUIDE } from '../guides/room-agent-guide.js';
import { agentOpening, supportBrief } from './prompt.js';

// ISS-1251: the brief is a map naming the room agent's guide, where each line's detail now lives;
// what the agent is taught is the brief and that guide together
const taught = (b: string): string => {
  expect(b).toContain('support.guide {}');
  return `${b}\n\n${ROOM_AGENT_GUIDE.body}`;
};

// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
//
// ISS-1239 (REQ-103, FB-641/FB-642, 2026-11-14): a user took many rounds to find a button because
// the channel assistant guided them in words alone, and a guide of many steps arrived as a stream of
// messages. The assistant cannot attach a file; the master can name one (master-tells takes uploads, and the
// room's agent posts them, ISS-1568). Neither text told either side to show the screen, so both now do, and each sentence is held here.

const flat = (s: string): string => s.split(/\s+/).join(' ');

const briefs = [
  supportBrief({ projectName: 'P', product: null, tools: [] }),
  supportBrief({
    projectName: 'P',
    product: null,
    tools: [],
    opening: agentOpening({ projectName: 'P', product: null, channels: ['#g'], ownerMode: false }),
  }),
].map(flat);

const guide = flat(DISPATCH_GUIDE.body);

describe('a person asking about a screen is shown that screen', () => {
  it('the room brief has the assistant say the steps in words, and promise the guide only once the request record landed', () => {
    for (const b of briefs) {
      expect(taught(b)).toContain('show them the screen as they see it: look first');
      expect(taught(b)).toContain(
        "You cannot post a PDF or a guide file into a users' room yourself (support.attach_file attaches a chat upload to an issue or feedback, never to a room)",
      );
      expect(taught(b)).toContain('record it with support.record { kind: request, project }');
      expect(taught(b)).toContain(
        'once that record landed say plainly that you have not seen the screen and that an illustrated guide follows in this thread, never a date',
      );
    }
  });

  it('the dispatch guide has the master build it on test data and make one PDF', () => {
    expect(guide).toContain('**A screen guide a room asked for.**');
    expect(guide).toContain('non-production environment with test data');
    expect(guide).toContain("never with a customer's data");
    expect(guide).toContain('goes as one PDF with one picture per step, in one message');
    expect(guide).toContain(
      'ends by telling the person to hand each new password privately to its authorized account holder',
    );
    expect(guide).toContain("never with a customer's data or a real password");
    expect(guide).toContain('Hand the bot the PDF with `master-tells` (`attachments`)');
  });
});
