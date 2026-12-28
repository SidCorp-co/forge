// An operations room's act and outcome (REQ-75 BC-20..BC-24), shared by its gate, reads and writes.

import type { IssueStatus } from '@forge/contracts/issue-machine';
import type { Refusal } from '@forge/contracts/refusal';
import type { SupportRecordKind } from '@forge/contracts/support';

export type OpsOutcome<T> = { ok: true; value: T } | { ok: false; refusals: Refusal[] };

export type OperationsActInput =
  | { action: 'projects' }
  | {
      action: 'issues';
      project: string;
      status?: IssueStatus | undefined;
      key?: string | undefined;
    }
  | {
      action: 'releases';
      project: string;
      app?: string | undefined;
      version?: string | undefined;
    }
  | { action: 'requirements'; project: string }
  | { action: 'feedback'; project: string; key?: string | undefined }
  | {
      action: 'move';
      thread: string;
      message: string;
      issue: string;
      project?: string | undefined;
      to: IssueStatus;
      reason?: string | undefined;
      voidQuestions?: string | undefined;
    }
  | {
      action: 'draft_requirement';
      thread: string;
      message: string;
      project: string;
      title: string;
      summary: string;
    }
  | {
      action: 'draft_feedback';
      thread: string;
      message: string;
      project: string;
      kind: SupportRecordKind;
      title: string;
      summary: string;
      requirement?: string | undefined;
      issue?: string | undefined;
      screen?: string | undefined;
    }
  | { action: 'research'; thread: string; url: string };
