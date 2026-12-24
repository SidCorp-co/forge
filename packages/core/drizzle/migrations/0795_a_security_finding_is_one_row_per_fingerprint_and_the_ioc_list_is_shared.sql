-- ISS-2147 (REQ-149 BC-4, BC-6): the finding record and the Forge-level IOC list.
--
-- security_findings: one row per (project, check, fingerprint). A check's script reports what it
-- sees; core inserts a fingerprint not yet here as `new` (the only report that wakes) and only moves
-- `last_seen_at` for one that is, `new` or `acknowledged`.
--
-- security_iocs: the indicators every project's edge-log and login checks read, seeded below from
-- /home/dev/forge-local-docs/incident-watch/watch.py (BAD_NETS, IOC_UAS), copied as values, the
-- duplicate '31.22.91.0/24' once. `scopes` keeps the watch's own split: 150.241.250.61/32 and
-- 141.11.205.11/32 are webauto-prod's alias addresses, indicators for SSH logins only (watch.py
-- OWN_ALIAS_NETS), never for log matching. Both tables are new: nothing is read, moved or dropped.
--
-- ROLLBACK: DROP TABLE security_findings; DROP TABLE security_iocs;
SET LOCAL lock_timeout = '10s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "security_findings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "check" text NOT NULL,
  "fingerprint" text NOT NULL,
  "summary" text NOT NULL,
  "state" text DEFAULT 'new' NOT NULL,
  "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
  "acknowledged_by" uuid REFERENCES "users"("id") ON DELETE RESTRICT,
  "acknowledged_at" timestamp with time zone,
  CONSTRAINT "security_findings_check_chk" CHECK ("check" in ('dependency-audit', 'secret-scan', 'host-diff', 'edge-log', 'db-drift')),
  CONSTRAINT "security_findings_state_chk" CHECK ("state" in ('new', 'acknowledged')),
  CONSTRAINT "security_findings_ack_chk" CHECK (("state" = 'acknowledged') = ("acknowledged_at" is not null and "acknowledged_by" is not null))
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "security_findings_fingerprint_uq" ON "security_findings" ("project_id", "check", "fingerprint");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "security_findings_project_idx" ON "security_findings" ("project_id", "state", "last_seen_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "security_iocs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kind" text NOT NULL,
  "value" text NOT NULL,
  "scopes" text[] NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "security_iocs_kind_chk" CHECK ("kind" in ('net', 'user_agent')),
  CONSTRAINT "security_iocs_net_chk" CHECK ("kind" <> 'net' or "value"::cidr is not null),
  CONSTRAINT "security_iocs_scopes_chk" CHECK (cardinality("scopes") > 0 and "scopes" <@ array['ssh','log']::text[])
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "security_iocs_value_uq" ON "security_iocs" ("kind", "value");--> statement-breakpoint
INSERT INTO "security_iocs" ("kind", "value", "scopes") VALUES
  ('net', '2.59.152.52/32', ARRAY['ssh','log']),
  ('net', '104.167.228.224/32', ARRAY['ssh','log']),
  ('net', '31.22.91.0/24', ARRAY['ssh','log']),
  ('net', '45.8.68.0/24', ARRAY['ssh','log']),
  ('net', '45.91.22.0/24', ARRAY['ssh','log']),
  ('net', '45.95.243.0/24', ARRAY['ssh','log']),
  ('net', '173.239.216.0/24', ARRAY['ssh','log']),
  ('net', '146.70.116.161/32', ARRAY['ssh','log']),
  ('net', '178.249.211.67/32', ARRAY['ssh','log']),
  ('net', '185.195.233.141/32', ARRAY['ssh','log']),
  ('net', '45.129.56.131/32', ARRAY['ssh','log']),
  ('net', '45.134.212.67/32', ARRAY['ssh','log']),
  ('net', '135.136.123.161/32', ARRAY['ssh','log']),
  ('net', '117.189.194.56/32', ARRAY['ssh','log']),
  ('net', '2a03:1b20::/32', ARRAY['ssh','log']),
  ('net', '2a02:6ea0::/32', ARRAY['ssh','log']),
  ('net', '2001:ac8::/32', ARRAY['ssh','log']),
  ('net', '2.59.152.0/24', ARRAY['ssh','log']),
  ('net', '2a0c:5700::/29', ARRAY['ssh','log']),
  ('net', '149.34.253.0/24', ARRAY['ssh','log']),
  ('net', '150.241.250.61/32', ARRAY['ssh']),
  ('net', '141.11.205.11/32', ARRAY['ssh']),
  ('user_agent', 'curl/7.88.1', ARRAY['log']),
  ('user_agent', 'curl/8.22.0', ARRAY['log'])
ON CONFLICT ("kind", "value") DO NOTHING;
