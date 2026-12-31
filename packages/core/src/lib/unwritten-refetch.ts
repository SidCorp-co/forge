// The refetch record the release dir could not take, held by the process that serves it (ISS-2385).

export const unwrittenRefetch: { record: string | null } = { record: null };
