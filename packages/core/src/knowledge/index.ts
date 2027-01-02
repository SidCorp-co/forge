export { KNOWLEDGE_REST_CARDS, teachingScenarioName } from './cards.js';
export { runKnowledgeEmbeddingBackfill } from './embedding-backfill.js';
export { upsertKnowledgeInputSchema } from './entry-input.js';
export {
  type DraftEmbedding,
  deleteFeedbackEmbedding,
  EMBEDDING_PROVIDER_NOT_CONFIGURED,
  embedText,
  type ItemEmbeddingStatus,
  itemEmbeddingOf,
  type NearestItem,
  nearestItems,
  unembeddedCounts,
  writeItemEmbedding,
} from './item-embeddings.js';
export {
  type LessonEntry,
  type LessonEntryMeta,
  lessonEntrySlug,
  lessonsMonthSlug,
  markLessonEntryInvalid,
  markLessonEntryWaiting,
  putLessonEntry,
  putLessonsMonthEntry,
  selectLessonEntries,
  setLessonEntryInjection,
} from './lesson-entries.js';
export {
  codeAnchorOf,
  entryForMap,
  type MapWriter,
  removeKnowledgeRelation,
  setKnowledgeModule,
  writeKnowledgeRelation,
} from './module-fields.js';
export {
  orgEntryForProject,
  orgKnowledgeCreatedAt,
  orgOnDemandSlugsOf,
  writeOrgKnowledge,
} from './org-knowledge.js';
export { orgKnowledgeRoutes } from './org-knowledge-routes.js';
export { keywordOrgRecall, type OrgRecallHit, semanticOrgRecall } from './org-recall.js';
export {
  findRecords,
  type KnowledgeFoundRecord,
  provideKnowledgePorts,
  provideTierPolicyPorts,
} from './ports.js';
export {
  type Anchors,
  anchorsMet,
  anchorsOf,
  flagKnowledgeForChange,
  type RecheckChange,
} from './recheck.js';
export {
  projectsHoldingRules,
  readLedgerRules,
  readRuleLedger,
  readRuleLedgerCheck,
} from './rule-ledger.js';
export {
  type RulingDeciderRead,
  rulingDecidersOf,
  rulingDecidersOfProjects,
} from './ruling-deciders.js';
export {
  type KnowledgeHit,
  keywordSearchKnowledge,
  queryVectorOf,
  searchKnowledge,
} from './search.js';
export {
  type AlwaysInjectFact,
  getKnowledgeEntry,
  type ProjectRuleRead,
  readKnowledgeEntry,
  readProjectRule,
  selectAllSlugsFromKnowledge,
  selectAlwaysInjectFromKnowledge,
  selectCaseRecordsFromKnowledge,
  selectOnDemandSlugsFromKnowledge,
  selectOnDemandSourcesFromKnowledge,
  updateKnowledgeLinks,
} from './service.js';
export { fillTaught, type TaughtValues, taughtBody } from './taught-body.js';
export { forgetTeaching, taughtText, textInForce } from './teaching.js';
export {
  guideOfPart,
  guideTeachingSlug,
  REQUIRED_TEACHING,
  TAUGHT_GUIDE_PARTS,
  TAUGHT_GUIDES,
} from './teaching-slugs.js';
export { upsertKnowledgeEntry } from './upsert.js';
