// The capability card of a room agent's render (ISS-1526; owner 2026-12-03: "replies are short, and
// anything about a screen, logic or a workflow is shown as an image in the thread"). Written from the
// ISS-1522 note: the agent was taught numbered steps for a process past 3 steps because no tool drew one.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';
import type { SupportAction } from './act-cards.js';

export const RENDER_ACT_CARDS = {
  render: {
    purpose: 'Draws a diagram, chart or drawing as a picture for a reply’s shots.',
    situations: [
      {
        when: 'a reply walks a flow (steps in order, work passed on), lays out a choice with your recommendation, explains how logic or a workflow runs, numbers or a trend, or a sketch that marks up a screen',
        do: 'draw it with support.render { thread, form: diagram | chart | drawing, spec } and post support.reply { thread, text, shots: [picture] } with one short line; a flow of any length is drawn, a choice laid out is its options in rows, and only one fact stays text',
        watch:
          'a diagram is mermaid text (flowchart TD), a chart Chart.js config JSON with type and data.datasets, a drawing one SVG, labels in the asker’s language; a spec the renderer cannot draw is refused SUPPORT_RENDER_SPEC_BAD with its words: correct it and render again; never a path on the box',
      },
    ],
    practice: [
      'A screen as the product shows it is looked at (support.look) and marked, never redrawn; draw only what no screen shows.',
    ],
    example: {
      thread: '86aGqsokzYezYNdvF',
      form: 'diagram',
      spec: 'flowchart TD\n  A[Order placed] --> B[Paid] --> C[Packed] --> D[Shipped]',
    },
    // ISS-1522 note and the owner's ruling of 2026-12-03: a process past 3 steps was told as numbered text;
    // ISS-2398 (REQ-112 BC-4): a reply about any flow or a stated choice carries its picture
    redFlag:
      'A process of more than 3 steps, a flow of logic or a trend told in text lines, where one picture shows it.',
    family: 'room.answer',
    audience: ['bot'],
    scenarios: ['a process of five steps told as a numbered list the person has to picture'],
  },
} satisfies Partial<Record<SupportAction, CapabilityCardBody>>;
