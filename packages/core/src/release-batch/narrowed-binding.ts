// ISS-2427 c7: a deploy of only some targets reaches production by those targets' applications alone;
// a production site's own binding is production whichever target is named, since no target says otherwise.
export function narrowedTo<B extends { id: string; config: unknown }>(
  binding: B,
  labels: readonly string[] | undefined,
): B {
  const targets = (binding.config as { targets?: unknown } | null)?.targets;
  if (!labels || !Array.isArray(targets)) return binding;
  const named = targets.filter((t) => labels.includes((t as { label?: unknown })?.label as string));
  return { ...binding, config: { ...(binding.config as object), targets: named } };
}
