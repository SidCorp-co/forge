/**
 * The texts of the refusals a person meets when adding someone to a project or an org. Each names
 * the way out, not only what was wrong (ISS-2134): the refusal is read by whoever hit it, and a
 * text with no route sends them to ask. Codes and statuses live with the contracts and do not change.
 */

// The project's own Settings > Advanced > "Move to another organization" moves a project; Settings → Org
// (the org's page) moves none (ISS-2134 criterion 4).
const MOVE_ROUTE =
  'PATCH /api/projects/:id {"orgId": ...}, or the project\'s Settings > Advanced > "Move to another organization"';
const MOVE_PROJECT = `move the project into an org they belong to (${MOVE_ROUTE})`;

export const NOT_ORG_MEMBER_TEXT = `this user is not a member of the project's org, so they cannot be added directly; ${MOVE_PROJECT}, or, if the org is a shared one, add them to the org first (an invitation by email) and then to the project; a personal org takes no members, so there only moving the project works`;

export const PERSONAL_ORG_IMMUTABLE_MEMBERS_TEXT = `a personal org cannot take members; ${MOVE_PROJECT.replace('an org they belong to', 'a shared org')}, then add the person there`;

export const MAIL_NOT_CONFIGURED_TEXT =
  `this instance has no mail transport (SMTP_HOST is unset), so the invitation could never reach its invitee; add the person directly (they must already be in the project's org) or move the project into an org they belong to (${MOVE_ROUTE}); an operator can also set SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASS, or SMTP_DEBUG=1 to log the link instead`;
