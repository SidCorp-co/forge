import { taughtText } from '../../knowledge/index.js';

/** The layers this repository ships, in the order a door renders them. */
const LAYER_IDS = [
  'identity',
  'method',
  'linking',
  'door-web',
  'door-web-agent',
  'door-rocketchat',
  'door-ba',
  'door-ba-first',
  'door-widget',
] as const;
export type LayerId = (typeof LAYER_IDS)[number];

/** A layer's whole text, where `{token}` marks a value the composer fills, or the taught text it reads (REQ-140 BC-1). */
export type PromptLayer =
  | { readonly id: LayerId; readonly text: string }
  | { readonly id: LayerId; readonly taught: string };

/**
 * What a door knows about itself. A key whose value is `null` drops the line that reads it; a
 * key absent from the map altogether is a fault, not an absence.
 */
export type LayerValues = Readonly<Record<string, string | null>>;

/** The lines several doors say in the same words, each one taught text a layer reads by its token. */
export const TAUGHT_LINES: Readonly<Record<string, string>> = {
  issueWorkLine: 'assistant-issue-work-line',
  awaitReplyLine: 'assistant-await-reply-line',
};

const PLACEHOLDER_RE = /\{(\w+)\}/g;
function renderLine(line: string, id: LayerId, values: LayerValues): string | null {
  const tokens = [...line.matchAll(PLACEHOLDER_RE)].map((m) => m[1] as string);
  for (const token of tokens) {
    if (!Object.hasOwn(values, token)) {
      throw new Error(
        `assistant prompt: layer "${id}" reads {${token}}, which the door composing it does not name; the doors name ${Object.keys(values).sort().join(', ') || 'nothing'}`,
      );
    }
    if (values[token] === null) return null;
  }
  return line.replace(PLACEHOLDER_RE, (_, token: string) => values[token] as string);
}

/** One layer's text, filled, with the lines its absent values drop taken out. */
function renderLayer(id: LayerId, text: string, values: LayerValues): string {
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const rendered = renderLine(line, id, values);
    if (rendered !== null) kept.push(rendered);
  }
  return kept.join('\n').trim();
}

/** The layers in order, filled from one values map; taught text is the project's, else the platform's. */
export async function composeLayers(
  layers: readonly PromptLayer[],
  values: LayerValues = {},
  projectId?: string,
): Promise<string> {
  const body = async (slug: string) => (await taughtText(slug, projectId)).body;
  const texts = await Promise.all(layers.map((l) => ('taught' in l ? body(l.taught) : l.text)));
  const lines = Object.entries(TAUGHT_LINES).filter(
    ([token]) => !Object.hasOwn(values, token) && texts.some((t) => t.includes(`{${token}}`)),
  );
  const filled: LayerValues = {
    ...Object.fromEntries(
      await Promise.all(lines.map(async ([token, slug]) => [token, await body(slug)])),
    ),
    ...values,
  };
  return layers
    .map((layer, i) => renderLayer(layer.id, texts[i] as string, filled))
    .filter((text) => text.length > 0)
    .join('\n\n');
}
