import { taughtText } from './teaching.js';

export type TaughtValues = Readonly<Record<string, string>>;

/** A taught body with each `{name}` its caller names filled once; a token it does not name stays as written. */
export function fillTaught(body: string, values: TaughtValues): string {
  return body.replace(/\{(\w+)\}/g, (token, name: string) =>
    Object.hasOwn(values, name) ? (values[name] as string) : token,
  );
}

export async function taughtBody(
  slug: string,
  values: TaughtValues = {},
  projectId?: string,
): Promise<string> {
  return fillTaught((await taughtText(slug, projectId)).body, values);
}
