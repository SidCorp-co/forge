-- ISS-1546 (REQ-116 BC-4): the design-approval dispatch gate `design_approved_for_build` is removed, so
-- a project document's `gates.overrides` can no longer name it (the overrides object is strict: a key
-- it does not know is a refused document). Each stored override of it is taken out of its document, and
-- each one is NAMED here, project and mode, so the removal is on the deploy record and not silent.
-- The mode it held no longer means anything: no gate holds a dispatch for want of an approval.
--
-- A design's own status (draft, proposed, approved, returned, withdrawn) is untouched: a proposed or
-- returned design is a review that is still open and blocks nothing; an approved one stays the revision
-- requirements and verdicts pin. Nothing in project_gate_changes is rewritten (insert-only history).
--
-- ROLLBACK: none needed for the schema; the removed override keys are listed in the NOTICE lines this
-- migration printed and can be written back through PUT /api/projects/:id/gates once the gate exists.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT project_id, document #>> '{gates,overrides,design_approved_for_build}' AS mode
    FROM project_config_documents
    WHERE document #>> '{gates,overrides,design_approved_for_build}' IS NOT NULL
  LOOP
    RAISE NOTICE 'ISS-1546: project % held the removed gate design_approved_for_build at mode %; the override is dropped from its project document', r.project_id, r.mode;
  END LOOP;
END $$;--> statement-breakpoint
UPDATE project_config_documents
SET document = jsonb_set(document, '{gates,overrides}', (document #> '{gates,overrides}') - 'design_approved_for_build')
WHERE document #>> '{gates,overrides,design_approved_for_build}' IS NOT NULL;
