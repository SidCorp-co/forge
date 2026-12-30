/** The door that removes a mistaken build link (ISS-2335), named by the refusals that send a reader to it. */
export const UNLINK_BUILD_DOOR = 'DELETE /api/projects/:id/workflows/:workflow/builds';

/** Where an issue already linked elsewhere is sent: the removal of its link, naming the design that holds it. */
export const alreadyLinkedHint = (
  projectId: string,
  issueRef: string,
  workflowId: string,
  flow: string = workflowId,
) =>
  `${issueRef} already builds workflow ${flow}; an issue builds one workflow. Where that link was a mistake, remove it with ${UNLINK_BUILD_DOOR.replace(':id', projectId).replace(':workflow', workflowId)} { issue: "${issueRef}", reason }, then link it here.`;
