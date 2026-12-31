-- 0540 gave `deploys.run` to each project's handle and skipped, saying nothing, the one with no
-- handle on its org membership. Such an account reaches no pane (HANDLE_HAS_NO_NAME), so no right is
-- given to it here; each is named, with what gives it one (ISS-2095 c9, ISS-2402). Writes nothing.
--
-- ROLLBACK: none, it changes no row.
DO $$
DECLARE missed record;
BEGIN
  FOR missed IN
    SELECT h.project_id, p.slug, h.user_id
    FROM (
      SELECT DISTINCT ON (m.project_id) m.project_id, m.user_id, m.grants
      FROM project_members m
      JOIN users u ON u.id = m.user_id
      WHERE u.kind = 'agent'
        AND NOT EXISTS (
          SELECT 1 FROM project_members other
          WHERE other.user_id = m.user_id AND other.project_id <> m.project_id
        )
        AND NOT EXISTS (SELECT 1 FROM steward_accounts s WHERE s.user_id = m.user_id)
        AND NOT EXISTS (SELECT 1 FROM org_agent_accounts o WHERE o.user_id = m.user_id)
      ORDER BY m.project_id, u.created_at, u.id
    ) h
    JOIN projects p ON p.id = h.project_id
    WHERE NOT ('deploys.run' = ANY (h.grants))
      AND NOT EXISTS (
        SELECT 1 FROM organization_members om
        WHERE om.user_id = h.user_id AND om.handle IS NOT NULL
      )
  LOOP
    RAISE NOTICE 'ISS-2095 c9: project % (%) agent account % has no name in its organisation and does not hold deploys.run. Name it, then grant it: PATCH /api/projects/%/members/% {"addGrants":["deploys.run"]}.',
      missed.slug, missed.project_id, missed.user_id, missed.project_id, missed.user_id;
  END LOOP;
END $$;
