process.env.DATABASE_URL ??= 'postgres://test:test@localhost:5432/forge_unit_placeholder';
process.env.JWT_SECRET ??= 'unit-test-placeholder-secret-at-least-32-chars';
process.env.DEVICE_TOKEN_PEPPER ??= 'unit-test-placeholder-pepper-at-least-32-chars';

const { provideTeachingReader } = await import('./src/knowledge/teaching.js');
const { seededReader } = await import('./src/knowledge/teaching-seed.fixture.js');
provideTeachingReader(seededReader);
// a unit run stores no sensitive value; tests/integration/sensitive-value-mask-e2e.test.ts proves the real mask
const { provideSensitiveMask } = await import('./src/lib/sensitive-mask.js');
provideSensitiveMask(async (_projectId, value) => value);
