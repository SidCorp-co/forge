// ISS-55 — an issue's criteria as rows (`GET /api/issues/:id/criteria`), each with its latest
// verdict, folded to the criterion standing whose badge reads the same on every screen, and beside
// them the retired rows with every verdict each earned (ISS-489).

import { formatAttachmentCap, safeAttachmentName } from "@forge/contracts/attachments";
import { issueKeys } from "./queries";
import { RELEASE_CLIP_MAX_BYTES, RELEASE_CLIP_MIMES, RELEASE_PICTURE_MIMES, releaseMediaKindOf } from "@forge/contracts/release-page";
import type { CriterionStanding } from "@forge/contracts/issue-vocabulary";
import { criterionStandingOf, type JudgedBuild, type StorefrontDraftVerdictView } from "@forge/contracts/verdict-identity";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { issueDetailApi } from "./detail-api";

export interface CriterionVerdict extends StorefrontDraftVerdictView {
  verdict: "pass" | "short" | "fail" | "skipped";
  reason: string | null;
  identityKind: "commit" | "runtime" | "design" | "contract" | "storefront_draft" | "commit_unresolved" | "release" | null;
  commitSha: string | null;
  runtimeRef: string | null;
  designFlow: string | null;
  designWorkflowId: string | null;
  designRevision: number | null;
  contractRef: string | null;
  contractVersion: string | null;
  /** The release a `release` verdict was judged on, where production names no commit it serves (ISS-900). */
  releaseVersion?: string | null;
  evidence: string[];
  authorAgency: "human" | "agent";
  backfilled: boolean;
  createdAt: string;
  /** On a live criterion's latest verdict: a builder's pass counted only because it predates the cutover. */
  countedUnderCutover?: boolean;
  /** On a live criterion's latest verdict: why a pass or short never counts, as core names it (contracts `verified-rule.ts:notCountedOf`); null where it may. */
  notCounted?: { code: string; detail: string } | null;
  /** On a live criterion's latest verdict: recorded by the run that built the issue, counted or not (ISS-2415). */
  byBuilder?: boolean;
}

export interface CriterionRow {
  id: string;
  n: number;
  statement: string;
  /** Its short title, the row's face (ISS-1131); null shows the statement's first clause. */
  title: string | null;
  position: number;
  requirementCriterionId: string | null;
  latest: CriterionVerdict | null;
}

/** A criterion a reword, a removal or a re-tie retired, with every verdict on it, newest first; none counts. */
export interface RetiredCriterionRow {
  id: string;
  n: number;
  statement: string;
  requirementCriterionId: string | null;
  retiredAt: string;
  verdicts: CriterionVerdict[];
}

/**
 * Where a criterion stands as the tab draws and counts it: a pass or short that never counts (only its
 * builder recorded it, REQ-74 BC-2) is not met, so it stands not judged until another run judges it.
 */
export function criterionRowStanding(latest: CriterionVerdict | null): CriterionStanding {
  return latest?.notCounted ? "unjudged" : criterionStandingOf(latest);
}

/** `issueId` is the uuid, or the display key with the `projectId` it is scoped by. */
export function useCriteria(issueId: string | undefined, projectId?: string) {
  return useQuery({
    queryKey: issueKeys.criteria(issueId, projectId),
    queryFn: () =>
      apiClient<{ criteria: CriterionRow[]; retired: RetiredCriterionRow[] }>(
        `/issues/${issueId}/criteria${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
      ),
    enabled: !!issueId,
  });
}

const WHOLE_SHA = /^[0-9a-f]{40}$/i;

export const isWholeSha = (sha: string) => WHOLE_SHA.test(sha.trim());

/**
 * The build a verdict on this issue is judged at by default, as core reads it
 * (`GET /issues/:id/judged-build`): the commit production serves where it carries the issue's work,
 * else the build that shipped it, else its merge commit, with how core knows. Read when the Judge
 * opens, since it may ask the live deployment and the repository.
 */
export function useJudgedBuild(issueId: string, enabled: boolean) {
  return useQuery({
    queryKey: issueKeys.judgedBuild(issueId),
    queryFn: () => apiClient<JudgedBuild>(`/issues/${issueId}/judged-build`),
    enabled,
    staleTime: 60_000,
  });
}

/** `short` counts as a pass; `skipped` is "could not judge", which needs a reason and never does. */
export type PersonVerdict = "pass" | "short" | "fail" | "skipped";

/** What a verdict cites: nothing, a file the issue already holds, or a new one uploaded as `as`. */
export type VerdictEvidence = { kind: "none" } | { kind: "attached"; name: string } | { kind: "upload"; file: File; as: string };

interface VerdictDraft {
  criterion: number;
  verdict: PersonVerdict;
  /** Blank only on `skipped`, which may name no build. */
  sha: string;
  /** Judged on the running build of the project's testing environment (`delivery.judgedOn`) at `sha`, sent as a runtime identity. */
  onTesting?: boolean;
  note: string;
  evidence: VerdictEvidence;
}

/** What the Judge form takes as a file: pictures, and the short clips a release page plays (REQ-40 BC-4). */
export const EVIDENCE_FILE_ACCEPT = [...RELEASE_PICTURE_MIMES, ...RELEASE_CLIP_MIMES].join(",");

export type EvidenceFileRefusal = { kind: "empty"; name: string } | { kind: "clipTooLarge"; name: string; cap: string } | { kind: "type"; name: string };

const CLIP_EXTENSION_MIME: Record<string, string> = { webm: "video/webm", mp4: "video/mp4" };

/**
 * Why a file may not be kept as a verdict's evidence, or null. A clip over `RELEASE_CLIP_MAX_BYTES` is
 * refused here, before any upload, so QA re-records it tighter: the ceiling is never raised and a
 * clip is never trimmed. A browser that names no type is read by the extension.
 */
export function evidenceFileRefusal(file: File): EvidenceFileRefusal | null {
  const name = file.name;
  if (file.size <= 0) return { kind: "empty", name };
  const mime = file.type || CLIP_EXTENSION_MIME[name.split(".").pop()?.toLowerCase() ?? ""] || "";
  const kind = releaseMediaKindOf(mime) ?? (mime.startsWith("image/") ? "picture" : null);
  if (!kind) return { kind: "type", name };
  if (kind === "clip" && file.size > RELEASE_CLIP_MAX_BYTES) return { kind: "clipTooLarge", name, cap: formatAttachmentCap(RELEASE_CLIP_MAX_BYTES) };
  return null;
}

/** The name an upload is stored under: its own, or the first `-n` free beside the issue's files. */
export function freeAttachmentName(name: string, taken: readonly string[]): string {
  const safe = safeAttachmentName(name);
  const held = new Set(taken);
  if (!held.has(safe)) return safe;
  const dot = safe.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [safe.slice(0, dot), safe.slice(dot)] : [safe, ""];
  for (let n = 2; ; n += 1) {
    const candidate = `${stem}-${n}${ext}`;
    if (!held.has(candidate)) return candidate;
  }
}

async function evidenceNames(issueId: string, evidence: VerdictEvidence): Promise<string[]> {
  if (evidence.kind === "none") return [];
  if (evidence.kind === "attached") return [evidence.name];
  const file = evidence.file.name === evidence.as ? evidence.file : new File([evidence.file], evidence.as, { type: evidence.file.type });
  return [(await issueDetailApi.uploadAttachment(issueId, file)).name];
}

/**
 * Records a person's verdict on one criterion: a new screenshot is attached to the issue first and
 * cited by the name core kept, an attached file is cited as it is, so the verdict's evidence resolves
 * to a file the tracker holds; the note is the verdict's reason. Core refuses a wrong verdict by name
 * and writes nothing.
 */
export function useRecordVerdict(issueId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (d: VerdictDraft) => {
      const evidence = await evidenceNames(issueId, d.evidence);
      const sha = d.sha.trim();
      return apiClient<{ verdictId: string }>(`/issues/${issueId}/verdicts`, {
        method: "POST",
        body: JSON.stringify({
          criterion: d.criterion,
          verdict: d.verdict,
          reason: d.note.trim() || null,
          // a release judged on its testing environment is proven only by a verdict on the build it runs (REQ-36 BC-18)
          identity: sha ? (d.onTesting ? { kind: "runtime", ref: sha } : { kind: "commit", sha }) : null,
          evidence,
        }),
      });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["issue", issueId] });
      void qc.invalidateQueries({ queryKey: ["issues", "standing"] });
    },
  });
}

