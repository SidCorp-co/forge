-- ISS-2095: a master asks for a slot in a room it voices; the fill is told to that master.
ALTER TABLE "support_secret_asks" ADD COLUMN "asked_by_project_id" uuid REFERENCES "projects"("id") ON DELETE cascade;
