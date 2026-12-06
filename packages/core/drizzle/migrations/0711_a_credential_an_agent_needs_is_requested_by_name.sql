-- ISS-1635 (REQ-122 BC-8): an agent that needs a credential holds no value for names it in a variable
-- proposal of act `request`, and the person granting it gives the value on approving. The act check
-- takes the third act.
--
-- ROLLBACK: DELETE FROM project_variable_proposals WHERE act = 'request';
--   ALTER TABLE project_variable_proposals DROP CONSTRAINT project_variable_proposals_act_chk,
--   ADD CONSTRAINT project_variable_proposals_act_chk CHECK (act IN ('set', 'delete'));

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
ALTER TABLE "project_variable_proposals" DROP CONSTRAINT "project_variable_proposals_act_chk";--> statement-breakpoint
ALTER TABLE "project_variable_proposals" ADD CONSTRAINT "project_variable_proposals_act_chk" CHECK ("act" IN ('set', 'delete', 'request'));
