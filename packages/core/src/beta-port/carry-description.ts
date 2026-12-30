import { createHash } from 'node:crypto';
import {
  type PeerAnswer,
  type PeerForge,
  readPeerIssueDescription,
} from '../integrations/peer-forge/index.js';
import type { CopyTarget, CopyWrite } from './carry.js';
import { feedbackBodyOf } from './ports.js';
import { copiedRowsOf, devDescriptionOf, recordCopy } from './store.js';

export interface DescriptionDeps {
  readDescription: (betaIssueId: string) => Promise<PeerAnswer<string | null>>;
  copiedRows: (betaIssueId: string) => Promise<Set<string>>;
  recordCopy: (copy: {
    betaIssueId: string;
    betaRowId: string;
    kind: 'description';
    devProjectId: string;
  }) => Promise<void>;
  devText: (target: CopyTarget) => Promise<string | null>;
  writeNote: (target: CopyTarget, uploaderId: string, text: string) => Promise<CopyWrite>;
}

const KIND = 'description';

export function editedDescriptionText(betaKey: string, text: string): string {
  return text === ''
    ? `Copied from forge-beta ${betaKey}: its description was edited on beta and emptied.`
    : `Copied from forge-beta ${betaKey}: its description was edited on beta and now reads:\n\n${text}`;
}

export async function carryDescription(
  deps: DescriptionDeps,
  input: {
    betaIssueId: string;
    betaKey: string;
    listed?: string | null | undefined;
    target: CopyTarget;
    uploaderId: string;
  },
): Promise<{ carried: boolean; refused: string[] }> {
  const { betaIssueId, betaKey, target } = input;
  const read =
    input.listed === undefined
      ? await deps.readDescription(betaIssueId)
      : { ok: true as const, value: input.listed };
  if (!read.ok) {
    return {
      carried: false,
      refused: [
        `${betaKey} description: ${read.refusal.code} (${read.refusal.detail}); tried again next fire`,
      ],
    };
  }
  const text = (read.value ?? '').trim();
  const betaRowId = `${betaIssueId}@${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  const copied = await deps.copiedRows(betaIssueId);
  if (copied.has(`${KIND}:${betaRowId}`)) return { carried: false, refused: [] };
  const record = () =>
    deps.recordCopy({ betaIssueId, betaRowId, kind: KIND, devProjectId: target.projectId });
  if (![...copied].some((k) => k.startsWith(`${KIND}:`))) {
    const dev = await deps.devText(target);
    if (dev !== null && (text === '' || dev.includes(text))) {
      await record();
      return { carried: false, refused: [] };
    }
  }
  const wrote = await deps.writeNote(
    target,
    input.uploaderId,
    editedDescriptionText(betaKey, text),
  );
  if (!wrote.ok) {
    return {
      carried: false,
      refused: [`${betaKey} description: ${wrote.code} (${wrote.detail}); tried again next fire`],
    };
  }
  await record();
  return { carried: true, refused: [] };
}

export function realDescriptionDeps(
  peer: PeerForge,
  writeNote: DescriptionDeps['writeNote'],
): DescriptionDeps {
  return {
    readDescription: (id) => readPeerIssueDescription(peer, id),
    copiedRows: copiedRowsOf,
    recordCopy,
    devText: (target) =>
      target.kind === 'feedback'
        ? feedbackBodyOf(target.projectId, target.itemId)
        : devDescriptionOf(target.issueId),
    writeNote,
  };
}
