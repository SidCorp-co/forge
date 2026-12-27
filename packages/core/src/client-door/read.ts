import type {
  ClientHome,
  ClientNews,
  ClientQuestion,
  ClientRequest,
  ClientSeatProjects,
  ClientTest,
} from '@forge/contracts/client-seat';
import { deliveryDatesOf } from '@forge/contracts/forecast';
import type { ActorAgency } from '@forge/contracts/permissions';
import { seatProjectIds } from '../client-seat/index.js';
import { type OwnItem, openClarificationsOf, reporterItems } from '../feedback/index.js';
import { readFeedbackForecastsOver } from '../forecast/index.js';
import { listProjectHeads } from '../projects/index.js';
import { shippedReleaseRuns } from '../release-batch/index.js';
import { readReleasePage, refreshInBackground } from '../release-page/index.js';
import { clientStatusOf, plainText, readsPlain } from './rules.js';

const NEWS_RELEASES = 3;
const NEWS_LINES = 3;

export async function readSeatProjects(userId: string): Promise<ClientSeatProjects> {
  const ids = await seatProjectIds(userId);
  if (ids.length === 0) return { projects: [] };
  const heads = await listProjectHeads(ids);
  return { projects: heads.map((h) => ({ slug: h.slug, name: h.name })) };
}

export async function readClientHome(
  projectId: string,
  viewer: { userId: string; agency: ActorAgency },
  now: Date = new Date(),
): Promise<ClientHome> {
  const [[head], own, news] = await Promise.all([
    listProjectHeads([projectId]),
    reporterItems(projectId, viewer),
    readNews(projectId),
  ]);
  if (!head) throw new Error(`client seat: no project ${projectId} behind a held seat`);
  const summaries = own.map((o) => o.summary);
  const forecasts = summaries.length
    ? await readFeedbackForecastsOver(summaries, projectId, null, now)
    : null;
  const lines = new Map(forecasts?.items.map((f) => [f.key, f]) ?? []);
  const requests = own.map((o) => requestOf(o, lines.get(o.summary.key)?.delivery ?? null));
  const titles = new Map(
    own.filter((o) => o.filed).map((o) => [o.summary.id, plainText(o.summary.title)]),
  );
  return {
    project: { slug: head.slug, name: head.name },
    waiting: { questions: await questionsOf(titles), tests: testsOf(own) },
    requests,
    news,
  };
}

function requestOf(o: OwnItem, delivery: Parameters<typeof clientStatusOf>[1]): ClientRequest {
  const status = clientStatusOf(o.summary, delivery);
  const dates = status === 'declined' ? null : deliveryDatesOf(delivery);
  return {
    id: o.summary.id,
    title: plainText(o.summary.title),
    status,
    expectedAt: dates?.p50At ?? null,
    latestAt: dates?.p85At ?? null,
    liveAt: status === 'live' ? (delivery?.shipped?.at ?? null) : null,
    answer: status === 'answered' && o.answer ? plainText(o.answer) : null,
  };
}

const testsOf = (own: readonly OwnItem[]): ClientTest[] =>
  own
    .filter((o) => o.filed && o.summary.phase === 'resolved' && o.summary.route?.route !== 'answer')
    .map((o) => ({ id: o.summary.id, title: plainText(o.summary.title) }));

async function questionsOf(titles: ReadonlyMap<string, string>): Promise<ClientQuestion[]> {
  if (titles.size === 0) return [];
  const rows = await openClarificationsOf([...titles.keys()]);
  return rows.flatMap((r) => {
    const step = r.steps.at(-1);
    if (!r.feedbackId || !step) return [];
    return [
      {
        id: r.id,
        round: step.round,
        prompt: plainText(step.prompt),
        request: titles.get(r.feedbackId) ?? '',
      },
    ];
  });
}

async function readNews(projectId: string): Promise<ClientNews[]> {
  const shipped = (await shippedReleaseRuns(projectId)).slice(-NEWS_RELEASES).reverse();
  return Promise.all(
    shipped.map(async ({ version }) => {
      const page = await readReleasePage({
        projectId,
        version,
        view: 'user',
        viewer: null,
        onOwed: refreshInBackground,
      });
      return {
        name: page.header.name && readsPlain(page.header.name) ? plainText(page.header.name) : null,
        releasedAt: page.header.releasedAt,
        lines: [...page.improvements, ...page.fixes]
          .map((c) => plainText(c.line))
          .filter(readsPlain)
          .slice(0, NEWS_LINES),
      };
    }),
  );
}
