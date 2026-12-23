// The teaching feature reads core's own shapes (`@forge/contracts/teaching`): an edit is one snapshot
// of a tier's whole set, of which it changed the texts its base held otherwise.
export type {
  TeachingEntry,
  TeachingInForce as TextInForce,
  TeachingList as TeachingOverview,
  TeachingScope,
  TeachingSnapshotRead as TeachingEditRead,
  TeachingSnapshotView as TeachingEdit,
  TeachingText,
} from "@forge/contracts/teaching";
