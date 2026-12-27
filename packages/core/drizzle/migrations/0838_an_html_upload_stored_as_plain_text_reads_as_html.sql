-- ISS-2096 c20: html files uploaded before an undeclared .html was typed from its name were stored
-- as text/plain, so they open as text. The download route serves text/html as an attachment, never inline.
UPDATE "issue_attachments" SET "mime" = 'text/html' WHERE "mime" = 'text/plain' AND "name" ~* '\.html?$';
--> statement-breakpoint
UPDATE "comment_attachments" SET "mime" = 'text/html' WHERE "mime" = 'text/plain' AND "name" ~* '\.html?$';
