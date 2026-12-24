// Whose master a placed message wakes (ISS-2111 criterion 2): the projects the receiver placed it on, among those it
// was offered, else the binding's own. The receiver is offered every project of the chat room, so the reach is that
// same list, never the one binding's alone (code overriding the receiver's choice was F1).
export function wakeTargetsOf(
  placedOn: readonly string[],
  offered: readonly string[],
  bindingProjects: readonly string[],
): string[] {
  const named = placedOn.filter((p) => offered.includes(p));
  return named.length > 0 ? [...new Set(named)] : [...bindingProjects];
}
