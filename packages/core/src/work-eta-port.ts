import { readProjectForecast } from './forecast/index.js';
import { provideIssueEtaPort } from './issues/index.js';

export function provideWorkEtaPort(): void {
  provideIssueEtaPort({
    etaOf: async (projectId, now) =>
      new Map(
        (await readProjectForecast(projectId, now)).issues.flatMap(({ issueId, forecast }) =>
          forecast.kind === 'forecast' ? [[issueId, forecast.p50At] as const] : [],
        ),
      ),
  });
}
