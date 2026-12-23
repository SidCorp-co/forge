-- ISS-1993 (REQ-137 BC-4, BC-6): the one agent account each kind of agent writes as in an
-- organization, so an agent's writes name the agent and not the person it answers or the shared orchestrator
-- account. Minted lazily by `credentials/org-agent-account.ts`. Insert-only.
--
-- The same migration names, on a question an agent asks a person that is no product question, the
-- member it is addressed to (`agent_questions.addressed_to_user_id`): the project's owner. It narrows
-- nobody, unlike `asked_of_user_id`.
--
-- ROLLBACK: ALTER TABLE "agent_questions" DROP COLUMN "addressed_to_user_id"; DROP TABLE "org_agent_accounts";
-- the agent users it names stay and are unreferenced.

SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE "org_agent_accounts" (
  "org_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "user_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "org_agent_accounts_kind_chk" CHECK ("kind" IN ('babo', 'room-agent'))
);--> statement-breakpoint
ALTER TABLE "org_agent_accounts" ADD CONSTRAINT "org_agent_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_agent_accounts" ADD CONSTRAINT "org_agent_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "org_agent_accounts_org_kind_uq" ON "org_agent_accounts" USING btree ("org_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "org_agent_accounts_user_uq" ON "org_agent_accounts" USING btree ("user_id");
--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "addressed_to_user_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_addressed_to_user_id_users_id_fk" FOREIGN KEY ("addressed_to_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
