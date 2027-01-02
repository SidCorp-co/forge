// The capability card of the site correction door (ISS-2276 c21, ISS-2224), beside its route
// (`site-correction-routes.ts`), built into the door catalog by `mcp/rest-cards-delivery.ts`.

import type { CapabilityCardBody } from '@forge/contracts/capability-cards';

export const SITE_CORRECTION_REST_CARDS = {
  'POST /api/projects/:projectId/releases/:version/site-corrections': {
    purpose:
      'Records that a declared site of a shipped release never went live, or that it serves it now.',
    situations: [
      {
        when: 'a release reads shipped but one separately deployed part (a web front, a bot) never went live',
        do: 'record that site `live: false` with `reason`, `evidence`, who it `waitsOn` and the `issueIds` it alone delivered: the release reads partly shipped and those issues stop reading live',
      },
      {
        when: 'the missing site now serves the release',
        do: 'record it `live: true` with the `evidence` read: the release reads fully shipped again and its wait clears',
      },
      {
        when: 'the part that never went live is not a declared site',
        do: 'declare it as a site of production in the project document (`environments.<production>.sites`) first, so a release record leaving it out is refused by name',
      },
    ],
    practice: [
      'The original site record stays readable; each correction is listed beside it (`siteCorrections`) with who made it, when, why and the evidence.',
      'Only a release marked shipped takes one; a release still open finishes naming the sites it reached.',
    ],
    example: {
      site: 'web',
      live: false,
      reason: 'the web front deploy failed; server and bot are live',
      evidence: 'curl -s https://web.example/version answers 1.2.0, not 1.3.0',
      waitsOn: 'the web team',
    },
    redFlag: 'Leaving a release read fully shipped while one of its sites serves the old build.',
    family: 'release',
    audience: ['master'],
    scenarios: ['a release read fully shipped while its web front served the old build (ISS-2224)'],
  },
} satisfies Record<string, CapabilityCardBody>;
