// What credential-doors.test.ts claims about every request access core's source makes: what each
// carrier member does, and for each input read by name, each whole read and each hono-family
// import, whether a presented credential arrives through it and why. The scan
// (credential-access.fixture.ts) finds the accesses by type; these tables are the claims a reviewer
// checks, and the test refuses an access none of them names, and an entry no access reads.

import type { Role, Surface } from './credential-ast.fixture.js';

/** The names of a template literal, split on whitespace. */
const words = (s: TemplateStringsArray) => s.join('').split(/\s+/).filter(Boolean);
/** The lines of a template literal, trimmed, blank lines dropped. */
const lines = (s: TemplateStringsArray) =>
  s
    .join('')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

/** Each carrier's members, by what they do (credential-ast.fixture.ts:Role). */
const members = (roles: Partial<Record<Role, string>>): ReadonlyMap<string, Role> =>
  new Map(
    Object.entries(roles).flatMap(([role, names]) =>
      (names ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((n) => [n, role as Role] as const),
    ),
  );

/** What each member of each carrier does; a member not listed here is refused by the scan. */
export const SURFACE: Surface = {
  Context: members({
    carrier: 'req',
    var: 'get',
    whole: 'env var',
    none: 'set json text body html redirect notFound newResponse header status res error finalized executionCtx',
  }),
  HonoRequest: members({
    carrier: 'raw',
    header: 'header',
    query: 'query queries',
    param: 'param',
    fields: 'valid',
    whole: 'json text parseBody formData arrayBuffer blob url bodyCache',
    none: 'method path routePath matchedRoutes addValidatedData',
  }),
  Request: members({
    carrier: 'headers clone',
    whole: 'url json text formData arrayBuffer blob body bytes',
    none: 'method signal',
  }),
  Headers: members({
    header: 'get has',
    whole: 'getSetCookie entries keys values forEach',
    none: 'set append delete',
  }),
  URL: members({
    carrier: 'searchParams',
    whole: 'search href toString toJSON username password hash',
    none: 'pathname origin host hostname port protocol',
  }),
  URLSearchParams: members({
    query: 'get getAll has',
    whole: 'entries keys values forEach toString',
    none: 'size set append delete sort',
  }),
  IncomingMessage: members({
    carrier: 'headers',
    // transformToByteArray: the AWS SDK's mixin on a response body it hands back (ISS-1364)
    whole: 'rawHeaders headersDistinct url pipe read transformToByteArray',
    event: 'on once',
    none: 'method statusCode statusMessage socket destroy resume',
  }),
  // every member of a header record is a header, read by its own name
  IncomingHttpHeaders: members({}),
  WebSocket: members({
    event: 'on once',
    none: 'send close terminate ping readyState OPEN bufferedAmount',
  }),
};

/** Each input a presented secret arrives in, by `<kind>:<name>`, and what it carries. */
export const CREDENTIAL_INPUTS: Readonly<Record<string, string>> = {
  'header:authorization': 'a bearer token: a PAT, a session JWT, a box token',
  'header:cookie': 'the session, refresh and preview viewer cookies',
  'header:sec-websocket-protocol': 'a browser socket’s bearer, as forge.bearer.<token>',
  'query:ticket':
    'a preview ticket, spent once for the viewer cookie; a box ticket, spent once for one socket',
  'param:token': 'an invitation token, looked up by its digest',
  'field:json:password': 'a password: checked at sign-in and re-auth, hashed at sign-up',
  'field:json:invitationToken':
    'an invitation token that names the address, the credential for opening an account',
  'field:json:pairing_code': 'a device login’s pairing code, approved by a signed-in person',
  'field:query:pairing_code': 'the same code, polled with no session for the box credential',
  'field:json:signature':
    'the signature core made over a claimed server command, presented by the infra agent with its result',
  'field:json:token': 'a share link’s token, opening one share',
  'field:query:token': 'an email verification token',
  'field:query:code': 'an OAuth authorization code; /pair passes a pairing code on',
  'field:query:state': 'an OAuth or GitHub connect state, checked against its cookie or HMAC',
  'header:x-hub-signature-256':
    'the instance GitHub App’s body signature, verified against its webhook secret before routing',
  'field:param:uploadId': 'an upload ticket: holding it is the right to write one file',
  'field:param:ticketId': 'a download ticket: holding it is the right to read one file',
  'field:form:code': 'an MCP client’s authorization code, redeemed once by its digest',
  'field:form:code_verifier': 'the PKCE verifier that code’s challenge was made from',
  'field:form:refresh_token': 'an MCP client’s refresh token, looked up by its digest and rotated',
  'field:param:token':
    'a feedback widget status link token, or a secret’s one-time write token (ISS-1348), each looked up by its SHA-256',
  'field:json:signed':
    'a client backend’s HMAC over a widget visitor’s id, checked against the binding’s signing secret',
};

const ROW_KEYS = 'an id, key, number or slug naming a row, checked under the caller’s permissions';

/** Every input no credential arrives in, grouped by why. */
export const PLAIN_INPUTS: Readonly<Record<string, readonly string[]>> = {
  'a Coolify application, database, backup, run or restore a project’s binding covers, the domains and health check an application takes, a backup’s schedule: names and settings, never a credential (ISS-2427)': words`
    field:json:backup field:json:database field:json:databasesToBackup field:json:domains
    field:json:frequency field:json:healthCheck field:json:into field:json:postgresDatabase
    field:param:backup field:query:database field:query:into`,
  'a header no credential rides in: media types, sizes, a cache validator or directive, the proxy’s view, a trace id, where a provider’s answer redirects': words`
    header:accept header:accept-encoding header:cf-connecting-ip header:cf-ray header:content-encoding
    header:content-length header:content-type header:host header:if-none-match header:link
    header:location header:mcp-protocol-version header:origin header:range
    header:ratelimit-name header:ratelimit-reset header:referer header:retry-after
    header:sec-fetch-dest header:user-agent header:x-forwarded-for
    header:x-forwarded-host header:x-forwarded-proto header:x-next-page header:x-real-ip
    header:x-request-id header:etag header:x-ratelimit-remaining header:x-ratelimit-reset
    header:cache-control`,
  'the peer project a master grants one write of a secret, by slug, checked against its ecosystem peers; never a credential (ISS-2430)': words`
    field:json:grant`,
  'the doors a taught text names and the snapshot a person or agent activates, checked against the door catalog and the tier’s own rows; never a credential (ISS-2026)': words`
    field:json:doors field:param:snapshotId`,
  'the room incident an agent records the owner’s word on, his words, and the days a replay reads, never a credential (ISS-2046)': words`
    field:param:incident field:json:word field:query:from field:query:to`,
  'what a scheduled run read before it weighed proposing an issue: fire ids and issue keys on its run record, never a credential (ISS-2284)': words`
    field:json:readFirst`,
  'the promise a master moves or releases and the settle a person reopens: the id of a room ledger record, never a credential (ISS-2288)': words`
    field:param:promise field:param:settle`,
  'the record that a case wait on the owner was overtaken, its evidence text, the owner taking it up again, and a seat withdrawing the wait it raised with its reason and evidence, never a credential (ISS-1603, ISS-2282)': words`
    field:json:overtaken field:json:withdraw`,
  'the project secret an exec order’s stdout is stored to: a project id, scope and name, never a value (ISS-2402)': words`
    field:json:stdoutSecret`,
  'the chat binding a proposed read is for, and the message id a run’s thread read cites: ids of records, never a credential (ISS-2095, ISS-2402)': words`
    field:json:bindingId query:message`,
  'the waiting server order a case seats the approver of: a command id, never a credential (ISS-2347)': words`
    field:json:order`,
  'the room message or case a person asked for a credential in, named on a variable proposal; an id, never a credential (ISS-2321)': words`
    field:json:asked`,
  'the first characters of a token an org admin looks up, too short to authenticate and refused past what is stored (ISS-2095)': words`
    field:json:prefix`,
  'what a scheduled run read before it weighed proposing an issue: ids of earlier fires and keys of issues, never a credential (ISS-2284)': words`
    field:json:readFirst`,
  'the calendar day a master token-meter read is asked for, never a credential (ISS-2094)': words`
    field:query:day`,
  'the runner box a machine hold names, an id looked up in the devices table (ISS-1995)': words`
    field:param:deviceId`,
  'the id of the release job a deploy is knowingly sent beside, compared with the job on the run (FB-1550)': words`
    field:json:overReleaseJob`,
  'the mobile app a store track write names, as people say it, never a credential (ISS-2341)': words`
    field:json:app`,
  'the sessions a box reports it watches and did not start: name, folder, role, tmux socket and target, state and dialog, never a credential (ISS-2384)': words`
    field:json:sessions`,
  'the agent sessions a box registered that are not Claude Code, and the name one is looked up by: paths, state and a one-line summary core scrubs, never a credential (ISS-2414)': words`
    field:json:agents field:query:name`,
  'whether a sign-in page follows a sign-out (`session=ended`), so a demo core shows its form': words`
    query:session`,
  'a header core’s own clients send: what they render, the project an /mcp call names, the run a box read is recorded against, the plugin version a narrowing is weighed against, the job a job pane acts for, the seat in a box’s pane a call was made from': words`
    header:x-forge-capabilities header:x-forge-job header:x-forge-plugin header:x-forge-project-slug
    header:x-forge-run header:x-forge-seat header:x-forge-unresolved-ref`,
  'a widget visitor, the page they are on and the origin that framed it, as the frame says, stored as data; the site key is public': words`
    field:json:context field:json:embeddedAt field:json:visitor field:json:visitorId field:param:siteKey`,
  'what a monitoring connection’s Prometheus and Alertmanager send once its sd or alerts token matched: the job discovered, the alerts fired (ISS-1225)': words`
    field:json:alerts field:query:job`,
  'a Google Sheet a person linked and the range read of it, read through core’s service account, never a credential (ISS-1575)': words`
    field:json:link field:json:range field:json:spreadsheetId field:json:tab`,
  'the people, ids and wording of a channel receiver\u2019s tree: a person of the room named by participant id, user id or external key, the id of a transcript message or an ask, and the receiver\u2019s own words for a decision\u2019s conditions, a point of the tree by id and the person a precedent is looked up for; never a credential (ISS-2039, ISS-2040)': words`
    field:json:person field:json:decidedBy field:json:conditions field:param:askId field:param:node
    field:query:message field:query:node field:query:person`,
  'the reply a room agent drafts and has checked against the line and post limits before it posts, kept nowhere and never a credential (ISS-1732)': words`
    field:json:draft`,
  'the id of an owner ask a master tells a result for, or an owner settles by his message, and the id of the owner’s message a room agent cites to hand a case on: an id of a record, never a credential (ISS-1717, ISS-1853)': words`
    field:json:ask field:json:ownerMessage`,
  'the regular expressions a watch matches against what Forge already logs, and the verdicts a release roster is judged with, never a credential (ISS-1638)': words`
    field:json:badPattern field:json:expectedPattern field:json:verdicts`,
  'what an agent is about to say is missing, in its own words, asked of Forge before it is said; no credential rides in it (ISS-1693)': words`
    field:json:want`,
  'a machine’s name, the user who holds it and a signed SSH certificate, as the servers catalogue stores them: a name, the id of a record and public material, never a secret (ISS-1847)': words`
    field:json:approverIds field:json:before field:json:certificate field:json:granteeId field:json:handoffPath field:json:holderId field:json:line field:json:result
    field:json:server
    field:json:service field:param:command field:param:grant field:param:line field:param:server field:param:service
    field:query:server`,
  'a recorded shell session’s grant, its id and the entries an agent appends, which core scrubs of secrets before storing them (ISS-1847)': words`
    field:json:entries field:json:grantId field:param:session`,
  'the masters a runner box reports it stopped placing after the bound of failed starts: a project slug, the attempt count and the last failure, stored as a master failure, never a credential (ISS-2234)': words`
    field:json:masterPlacements`,
  'the app a grantee names and the id of the app_token grant a broker relay call runs under: a service name and the id of a record, never the credential (there is none, ISS-1960)': words`
    field:param:app field:query:grantId`,
  'which typed read of a project’s own store is asked and the shop site it is about, a listed name and a site’s id or name; the door takes no SQL and no credential (ISS-1847)': words`
    field:json:read field:json:site`,
  'who asked, who carries it and what it waits on, as an agent writes them on an owner ask: stored text read back in the owner’s summary, never a secret (ISS-1855)': words`
    field:json:askedBy field:json:carriedBy field:json:waitsOn`,
  'a corrected what of an owner ask and why it was corrected, in the carrier’s words: stored text read back in the owner’s summary, never a secret (ISS-2433)': words`
    field:json:correction`,
  'the file name of a renderer core serves a room render’s box page (ISS-1526), matched against a fixed list of two; no credential rides in it': words`
    param:name`,
  [ROW_KEYS]: words`
    param:bindingId param:fb param:file param:id param:projectId param:provider param:questionId param:slug param:target param:userId
    param:templateId param:version query:projectId
    field:param:agentUserId field:param:aid field:param:approvalId field:param:at
    field:param:attachmentId field:param:bid field:param:bindingId field:param:code
    field:param:calibrationId field:json:reply
    field:param:commentId field:param:contract field:param:did field:param:doc field:param:draftId field:param:edgeId
    field:param:eventId
    field:param:executionId field:param:fb field:param:fire field:param:fireId field:param:id field:param:issue
    field:param:issueId field:param:issueKey field:param:itemId field:param:key field:param:link
    field:param:memoryId field:param:mk field:param:module field:param:name field:param:namingId
    field:param:number field:param:findingId field:json:file field:query:externalId
    field:param:orgId field:param:part field:param:participantId field:param:patternId field:param:pid
    field:param:profileId field:param:project field:param:projectId field:param:provider
    field:param:queryId field:param:ref field:param:reportId field:param:req field:param:sha
    field:param:requestId field:param:run field:param:runId field:param:runnerId
    field:param:scheduleId field:param:scope field:param:sessionId field:param:shareId
    field:param:sid field:param:skillId field:param:slug field:param:templateId
    field:param:turnId field:param:userId field:param:version field:param:waitId field:param:watchId
    field:param:workflow field:param:workflowId field:param:roomId field:param:source
    field:query:assignee field:query:assigneeId field:query:connectionId field:query:createdBy
    field:query:deviceId field:query:installation_id field:query:integrationId field:query:issue
    field:query:issueId field:query:memoryId field:query:orgId field:query:rid field:query:project
    field:query:pipelineRunId field:query:projectId field:query:requirement
    field:query:resourceUuid field:query:rootIssueId field:query:run field:query:runId field:query:session field:query:sessionId
    field:query:scheduleId field:query:sourceRef field:query:feedback field:query:workflow field:query:ref field:query:actor
    field:query:id field:json:conversation
    field:json:acceptedOn field:json:activeOrgId field:json:agentSessionId field:json:agent_id field:json:areaId
    field:json:assigneeId field:json:attachmentIds field:json:boundProjectId
    field:json:claimHolders field:json:claudeSessionId field:json:clientToken field:json:commits field:json:dependsOnId
    field:json:deploymentUuid field:json:deviceId field:json:duplicateOf field:json:externalId field:json:failedSessionId
    field:json:fromTurnId field:json:id field:json:ids field:json:inReplyTo
    field:json:forgeQuestion field:json:integrationId field:json:issue field:json:issueId field:json:issueIds field:json:issues
    field:json:issueKey field:json:issueKeys field:json:jobId field:json:knowledgeEntryId
    field:json:option field:json:optionId field:json:orgId field:json:parentId field:json:passId field:json:patchId
    field:json:pipelineRunId field:json:project field:json:projectId field:json:projectIds field:json:proposal
    field:json:providerRef field:json:readThrough field:json:recommendedOptionId field:json:ref
    field:json:requirement field:json:requirements
    field:json:resourceUuid field:json:rid field:json:run field:json:runId field:json:runIds field:json:runnerId
    field:json:sessionId field:json:slug field:json:rule field:json:sourceRef field:json:subjectId
    field:json:targetProjectSlug field:json:templateId field:json:turnId field:json:thread field:json:followsUp field:json:report field:json:matter field:json:closes field:json:asks field:json:settles field:json:promise field:json:changed field:query:attachTo field:query:question field:query:about
    field:json:asker field:json:tool field:json:connectionId field:json:agreement field:query:thread field:param:thread
    field:json:userId field:json:workflowId field:json:signalKey field:json:detectorKey
    field:json:operationId field:json:issuePrefix field:query:deploymentUuid field:query:target
    field:query:provider field:query:requestId field:json:reviewers field:json:teamReviewers
    field:param:actId field:query:subject field:json:owner field:json:item field:json:attachTo field:json:job field:json:act field:json:mockup field:json:revises
    field:json:supersedes field:json:replaces field:json:updates field:param:rid field:param:ruleId
    field:param:username field:json:recheck
    field:json:member field:json:threads field:json:after field:json:check field:json:room field:json:askId
    field:json:actId field:json:spanId field:param:spanId
    field:json:fire field:json:cleanupRun field:json:covers field:json:profile field:param:debt field:json:repeat
    field:param:n field:param:environment field:param:proposal field:param:variable field:json:environment
    field:query:environment
    field:param:keyId field:param:tellId field:param:messageId field:json:module field:param:relationId
    field:json:pictures field:json:shots field:json:noPersonData field:json:card field:json:choices field:json:actor field:json:as field:json:service field:json:provider field:param:actionId
    field:json:shape field:param:ask field:json:topic field:param:caseId field:json:case field:json:metBy`,
  'prose a person or an agent writes: a title, a body, a message, a note': words`
    field:json:about field:json:acceptanceCriteria field:json:alt field:json:answer
    field:json:assistantInstructions field:json:assumed field:json:body field:json:brief
    field:json:caption field:json:changeSummary field:json:content field:json:description
    field:json:detail field:json:diagnosis field:json:greeting field:json:instructions
    field:json:intro field:json:message field:json:narrative field:json:note
    field:json:observedSteps field:json:plan field:json:plain field:json:prompt field:json:reason
    field:json:releaseNotes field:json:soul field:json:summary field:json:text
    field:json:textContent field:json:title field:json:tldr field:json:flow field:json:why field:json:whereSeen field:json:product field:json:submitKey
    field:json:recommendation field:json:deliveredIn
    field:json:raw field:json:localGuide field:json:skillMd field:json:decision field:json:recheckWhen
    field:json:suggestion field:json:evidence field:json:emoji field:json:name field:json:role
    field:json:displayName field:json:runName field:json:shortName field:json:request field:json:account
    field:json:lines field:json:sides field:json:withoutClip field:json:rationale field:json:said
    field:json:delta field:json:conclusion field:json:action field:json:next
    field:json:statement field:json:askFor field:json:question field:json:words field:json:finding field:json:direct
    field:json:learned field:json:confirmation
    field:json:misread field:json:means field:json:quote field:json:aliases
    field:json:trades field:json:costs field:json:endsWhen field:json:what field:json:example`,
  'a command a support room runs on a host its grant names, and what the box answers it ran; core checks the grant before the box is asked, and the output is scrubbed before anyone reads it': words`
    field:json:command field:json:stdout field:json:stderr`,
  'a structured part of a record core validates and stores; it admits nobody': words`
    field:json:log
    field:json:releaseVisual field:json:other field:json:output field:json:answers field:json:artifact field:json:attachments
    field:json:duties field:json:outsideBot field:json:ruling field:json:testing field:json:ruleCard field:json:ruleCardWhy
    field:json:resolve field:json:seat field:json:seats field:json:waitOn
    field:json:awaitsDesign field:json:awaitsMerge field:json:askedOf field:json:waitsOn field:json:who field:json:bindings field:json:block field:json:blocker
    field:json:build field:json:capabilities field:json:carried field:json:carry field:json:category field:json:shippedIn
    field:json:changes field:json:checklist field:json:checkpoint field:json:checks field:json:reruns field:json:testResults
    field:json:condition
    field:json:clientVersion field:json:codes field:json:color field:json:config field:json:contract field:json:contracts field:json:acceptUnmeasured
    field:json:sites field:json:addGrants field:json:removeGrants
    field:json:createIssue field:json:criteria field:json:cron field:json:designs
    field:json:dialog field:json:diff field:json:disk field:json:document field:json:drift
    field:json:ecosystem field:json:edges field:json:events field:json:expect field:json:facts
    field:json:feedback field:json:fields field:json:files field:json:findings field:json:from field:json:mergedAt field:json:landedAt
    field:json:landing field:json:artifacts
    field:json:gate field:json:grants field:json:handle field:json:handles field:json:identity
    field:json:inputs field:json:items field:json:kind field:json:labels field:json:anchor field:json:term
    field:json:mergeRefused field:json:merged field:json:messages field:json:metadata
    field:json:mime field:json:model field:json:modules field:json:names field:json:needed
    field:json:needs field:json:node field:json:ops field:json:options field:json:params field:json:path
    field:json:patch field:json:paths field:json:pattern field:json:payload field:json:people field:json:phase
    field:json:picture field:json:plugins field:json:pool field:json:presence field:json:probe
    field:json:prepare field:json:probes field:json:record field:json:relations field:json:release
    field:json:salvage field:json:scope field:json:screen field:json:script field:json:semantic
    field:json:session field:json:sessionContext field:json:skill field:json:skillNames
    field:json:skillsRanWith field:json:snapshot field:json:source field:json:spec
    field:json:standing field:json:step field:json:steps field:json:stillWaits field:json:mark field:json:stop
    field:json:subject field:json:target field:json:targetPhase field:json:targets field:json:ties field:json:to
    field:json:opens
    field:json:touched field:json:turnError field:json:type field:json:uiSnapshot
    field:json:usage field:json:value field:json:verdict field:json:criterion field:json:via
    field:json:voidQuestions field:json:unmet field:json:fromVariable field:json:fromApplication field:json:mountPath
    field:json:workState field:json:workflow field:json:worktree field:json:query
    field:json:error field:json:origin field:json:permissionPrompt field:json:contentBase64 field:json:binaries
    field:json:basis field:json:claims
    field:json:endpoint field:json:by field:json:cites field:json:intent field:json:recommended
    field:json:reportedBy field:json:resolves field:json:refused field:json:broken
    field:json:key field:json:url field:json:failure
    field:json:screenshot field:json:args
    field:json:impact field:json:debts field:json:cleared field:json:remains field:json:ci
    field:json:set field:json:schedule field:json:connection field:json:failed field:json:missed
    field:json:door field:json:mode field:json:acts field:json:attach
    field:json:label field:json:portsExposes field:json:coolifyProjectUuid field:json:environmentName`,
  'a time, a version or a time zone': words`
    field:json:agentVersion field:json:dueAt field:json:dueBy field:json:expectedEditedAt
    field:json:followUpAt
    field:json:expiresAt field:json:minVersion field:json:parkDeadlineAt field:json:readAt
    field:json:readWhen field:json:timeZone field:json:until field:json:validUntil
    field:json:startedAt field:json:version field:json:corrects field:query:tz field:json:since
    field:json:recordingStartedAt field:json:at`,
  'a git name: a branch, a commit, a path in a repository, the smart-HTTP service git asks for': words`
    param:rest field:query:service field:json:agentCommit field:json:atSha field:json:base field:json:branch field:json:commit
    field:json:head field:json:repoPath field:json:sha`,
  'what a box says about itself: its name, its platform, a machine id core hashes': words`
    field:json:device_hostname field:json:device_label field:json:device_platform
    field:json:machine_id field:json:box field:json:trees field:json:unread`,
  'a third party’s token core stores or forwards to that service; it checks no caller': words`
    field:json:apiToken field:json:authToken field:json:clientSecret field:json:headers field:json:oauth
    field:json:secrets`,
  'an address: a mailbox, a service URL, a git host, where to go after sign-in': words`
    param:host field:json:baseUrl field:json:serverUrl field:json:host field:json:protocol
    field:json:email field:query:email field:query:redirect field:json:address`,
  'an MCP client’s OAuth request: who it is, where to send the answer, a PKCE challenge (a hash, never its verifier), the reach asked for and its own opaque state': words`
    field:form:client_id field:form:grant_type field:form:redirect_uri field:form:resource
    field:form:scope field:json:client_id field:json:client_name field:json:code_challenge
    field:json:grant_types field:json:permissions field:json:project_ids field:json:redirect_uri
    field:json:redirect_uris field:json:resource field:json:response_types field:json:state
    field:json:token_endpoint_auth_method field:query:client_id field:query:code_challenge
    field:query:redirect_uri field:query:resource field:query:scope`,
  'a filter, a sort, a page or a view of a read; a provider’s error code': words`
    field:query:bot field:query:after field:query:archived field:query:before field:query:category
    field:query:cites field:query:cursor field:query:includeFiles field:query:intent
    field:query:key field:query:kind field:query:label field:query:labels field:query:metadataType
    field:query:module field:query:party field:query:q field:query:search field:query:status
    field:query:area field:json:areas field:json:area field:json:q field:json:module field:json:status
    field:query:step field:query:steps field:query:verb field:query:view field:query:error
    field:query:errorCode field:query:method field:query:path field:query:query field:query:start field:query:end field:query:release
    field:query:window field:query:role field:query:since field:query:until field:query:door
    field:query:room field:query:tool`,
  'a value core’s own middleware set once it admitted the caller, never the secret': words`
    var:agency var:agentUserId var:authUserResolution var:chatWriteAdmitted var:device
    var:deviceId var:onBehalfOf var:patDeviceId var:patRequestClass var:patRequestResolution
    var:patActRecorded var:patRequestWrites var:patTokenId var:pluginClient var:principal var:requestId
    var:sessionCookie var:user var:userId var:userTokenResolution`,
};

/** Each whole read a presented secret arrives in, by `<module> <what> in <owner>`, and what. */
export const CREDENTIAL_READS: Readonly<Record<string, string>> = {
  'support/secret-write.ts HonoRequest.text in module code':
    'a secret’s value a one-time write URL sets at its one slot (ISS-1348), kept by fingerprint and never answered',
  'auth/oauth/handler.ts Context handed to hono:getCookie in handleCallback':
    'the OAuth state cookie',
  'auth/oauth/handler.ts HonoRequest.url in handleCallback':
    'the callback URL: the provider’s code and state',
  'auth/oauth/handler.ts URL.search in handleCallback': 'the same callback query',
  'integrations/identity/github.ts URL handed to openid-client:authorizationCodeGrant in githubProvider':
    'the callback URL, its code exchanged with GitHub',
  'integrations/identity/oidc.ts URL handed to openid-client:authorizationCodeGrant in finish':
    'the callback URL, its code exchanged with the provider',
  'integrations/support-api/owner-oauth.ts URL handed to openid-client:authorizationCodeGrant in tradeOwnerCode':
    'the callback URL core rebuilds from the product’s code and state, its code traded with the product',
  'integration-door/mcp-relay-routes.ts Headers.entries in module code':
    'an agent’s relayed MCP request headers, its relay ticket among them; only Mcp-Param-* go upstream',
  'integration-door/webhook-inbound-routes.ts HonoRequest.header(map.signatureHeader) in module code':
    'a provider’s body signature or shared token',
  'orgs/invitations-routes.ts HonoRequest.param() in module code':
    'the path parameters, the invitation token among them',
  'projects/invitations-routes.ts HonoRequest.param() in module code':
    'the path parameters, the invitation token among them',
  ...Object.fromEntries(
    lines`
      previews/relay.ts IncomingHttpHeaders handed to @types/node:httpRequest in relayPreviewRequest
      previews/relay.ts IncomingHttpHeaders handed to @types/node:httpRequest in relayPreviewUpgrade
      previews/relay.ts IncomingHttpHeaders handed to lib:entries in upstreamHeaders
      previews/relay.ts IncomingHttpHeaders[name] in upstreamHeaders
      previews/relay.ts IncomingMessage.rawHeaders in relayPreviewUpgrade
      previews/relay.ts IncomingMessage.url in relayPreviewRequest
      previews/relay.ts IncomingMessage.url in relayPreviewUpgrade`.map((key) => [
      key,
      'a viewer’s request, forwarded to the preview with Forge’s cookies cut out; its URL may carry a ticket',
    ]),
  ),
  'boxes/viewer.ts IncomingMessage.url in acceptBoxUpgrade':
    'a box socket’s URL: its one-minute ticket, spent once (ISS-1276)',
  'boxes/viewer.ts URLSearchParams handed to lib:fromEntries in acceptBoxUpgrade':
    'the same query, the ticket and the frame rate, read through boxViewQuerySchema',
};

/** Every whole read no credential arrives in, grouped by why. */
export const PLAIN_READS: Readonly<Record<string, readonly string[]>> = {
  'a secret’s value a granted peer project’s master writes behind requireAuth (ISS-2430), as the variables door’s `value` is; it authenticates nothing': lines`
    support/master-fix-route.ts HonoRequest.text in mountSecretGrantRoutes`,
  'a widget session’s event stream, opened once its token was checked; it reads nothing of the request': lines`
    widget/stream.ts Context handed to hono:streamSSE in widgetStream`,
  'an outbound URL, header set or module URL core builds, never a request to core (and the order door reading a candidate env value, which it refuses when it holds userinfo)': lines`
    assistant/identity/link-url.ts URLSearchParams.toString in speakerLinkUrl
    contracts-generate.ts URL.href in baseOf
    integrations/autoflow/refresh.ts URLSearchParams.toString in requestRefresh
    integration-door/github-connect-shared.ts URLSearchParams.toString in strandedAt
    integrations/deploy/coolify/client.ts URLSearchParams.toString in CoolifyClient
    integrations/prometheus/client.ts URL.toString in queryThrough
    integrations/deploy/coolify/health-probe.ts URL handed to @types/node:fetchImpl in probeHealth
    integrations/deploy/runtime-probe.ts URL handed to @types/node:fetchImpl in askProbe
    integrations/deploy/runtime-probe.ts URL.href in readRuntimeProbe
    integrations/github/octokit.ts URL handed to @types/node:inner in boundedFetch
    integrations/google/auth.ts URLSearchParams handed to @types/node:doFetch in googleAccessToken
    integrations/github/published-releases/fetch-release.ts URL.href in isMain
    integrations/sentry/promise-hook-probe.ts URL.href in module code
    integrations/identity/github.ts URL.href in githubProvider
    integrations/identity/oidc.ts URL handed to openid-client:discovery in configFor
    integrations/identity/oidc.ts URL.href in start
    integrations/support-api/owner-oauth.ts URL.href in ownerAuthorizationUrl
    credentials/mcp-oauth-shape.ts URL.toString in redirectWith
    boxes/sign-in.ts URL handed to lib:set in environmentsWithAddress
    boxes/sign-in.ts URL.toString in signInBoxAs
    boxes/sign-in.ts URL.toString in lostOnReopen
    support/look-act.ts URL.toString in lookAct
    integrations/inbound-door.ts URL.search in sameEndpoint
    servers/order-values.ts URL.hash in isPlainUrl
    servers/order-values.ts URL.password in isPlainUrl
    servers/order-values.ts URL.username in isPlainUrl
    servers/order-values.ts URLSearchParams iterated in isPlainUrl
    integrations/llm/embeddings-client.ts URL handed to @types/node:fetchFn in timedFetch
    integrations/rocketchat/attachment-fetch.ts URL.toString in fetchAttachment
    integrations/rocketchat/rest-client.ts URLSearchParams.toString in fetchBotMembership
    integrations/rocketchat/rest-get.ts URLSearchParams.toString in rcGetAnswer
    integrations/sentry/endpoints.ts URLSearchParams.toString in sentryOrgIssuesUrl
    integrations/support-api/call.ts URL handed to @types/node:fetchImpl in callGranted
    sandbox/run.ts URL handed to @types/node:Worker in runScript
    sandbox/run.ts URL.href in workerEntry
    skills/builtin-seed.ts URL handed to @types/node:fileURLToPath in defaultSkillsRoot`,
  'a Google Sheet’s address a person posted, parsed for its sheet id and tab; it carries no credential (ISS-1575)': lines`
    integrations/google/read.ts URL.hash in sheetFromLink
    integrations/google/read.ts URL.search in sheetFromLink`,
  'a redirect or resource URL an MCP client names, checked for its shape; it carries no credential': lines`
    credentials/mcp-oauth-routes.ts URL.hash in resourceIsOurs
    credentials/mcp-oauth-routes.ts URL.search in resourceIsOurs
    credentials/mcp-oauth-shape.ts URL.hash in redirectUriFault
    credentials/mcp-oauth-shape.ts URL.password in redirectUriFault
    credentials/mcp-oauth-shape.ts URL.search in redirectUriRegistered
    credentials/mcp-oauth-shape.ts URL.username in redirectUriFault`,
  'a cookie written or cleared on the answer, never read': lines`
    auth/oauth/state.ts Context handed to hono:deleteCookie in clearStateCookie
    auth/oauth/state.ts Context handed to hono:setCookie in setStateCookie
    credentials/cookie.ts Context handed to hono:deleteCookie in clearSessionCookie
    credentials/cookie.ts Context handed to hono:deleteCookie in writeSessionCookie
    credentials/cookie.ts Context handed to hono:setCookie in writeSessionCookie`,
  'frames on a socket core opened to Rocket.Chat': lines`
    integrations/rocketchat/ddp-client.ts WebSocket.on cast to WsLike in publicSocket`,
  'a project host agent’s remote write, its labels read and its bytes forwarded to its monitoring connection once its agent token matched; a scrape URL a binding names, split into its target (ISS-1225)': lines`
    monitoring/routes.ts HonoRequest.arrayBuffer in module code
    integrations/prometheus/render.ts URLSearchParams iterated in scrapeGroups`,
  'a file’s bytes, stored as an attachment or upload': lines`
    agent-sessions/attachment-routes.ts HonoRequest.parseBody in module code
    comments/attachment-routes.ts HonoRequest.parseBody in module code
    issues/attachment-routes.ts HonoRequest.parseBody in module code
    boxes/routes.ts HonoRequest.parseBody in module code
    uploads/routes.ts HonoRequest.arrayBuffer in module code`,
  'a chat’s held write, its body and query replayed as they came once the person agrees': lines`
    assistant/agreement/rest-hold.ts HonoRequest.arrayBuffer in holdSessionWrite
    assistant/agreement/rest-hold.ts HonoRequest.url in holdSessionWrite
    assistant/agreement/rest-hold.ts URL.search in holdSessionWrite`,
  'a validated target whose type names no fixed keys; the handler reads the fields it names': lines`
    auth/oauth/routes.ts HonoRequest.valid(query) in module code
    credentials/mcp-oauth-routes.ts HonoRequest.valid(form) in module code
    credentials/mcp-oauth-routes.ts HonoRequest.valid(json) in module code
    comments/entity-routes.ts HonoRequest.valid(param) in module code
    ecosystem/link-routes.ts HonoRequest.valid(json) in module code
    ecosystem/project-routes.ts HonoRequest.valid(json) in module code
    ecosystem/routes.ts HonoRequest.valid(json) in module code
    integration-door/github-connect-routes.ts HonoRequest.valid(query) in module code
    integration-door/issue-merge-routes.ts HonoRequest.valid(json) in module code
    integration-door/issue-merge-routes.ts HonoRequest.valid(param) in module code
    issues/merge-routes.ts HonoRequest.valid(json) in runMergeMarker
    issues/merge-routes.ts HonoRequest.valid(param) in runMergeMarker
    jobs/lifecycle-routes.ts HonoRequest.valid(json) in module code
    project-config/routes.ts HonoRequest.valid(json) in module code
    projects/master-charter-routes.ts HonoRequest.valid(json) in module code
    release-batch/version-routes.ts HonoRequest.valid(json) in module code
    security/routes.ts HonoRequest.valid(json) in module code
    requirements/route-kit.ts HonoRequest.valid(json) in draftPictureFits
    workflows/routes.ts HonoRequest.valid(json) in module code
    feedback/server-key-door.ts HonoRequest.valid(json) in checkedBody
    feedback/server-key-door.ts HonoRequest.valid(json) in reportWithIntakeKey`,
  'the request handed to core’s own router, gates and body checks, which read it here': lines`
    index.ts Request handed to hono:fetch in module code
    web-host/mount.ts Request handed to hono:fetch in hostTheWeb
    web-host/mount.ts Context handed to hono:host in hostTheWeb
    middleware/route-refs.ts Request handed to hono:dispatch in resolvingRouteRefs
    middleware/route-refs.ts Context handed to hono:authenticate in refuseUnresolvedRefs
    middleware/auth.ts Context handed to hono:auth in requireAuthOrLand
    middleware/auth.ts Context handed to hono:verified in requireAuthOrLand
    middleware/zod-validator.ts Context handed to hono:middleware in refuseUndeclaredBodyType
    lib/upload-body-limit.ts Context handed to hono:limiter in uploadBodyLimit
    middleware/chat-write-hold.ts Context handed to hono:matchedRoutes in chatWriteRouteOf
    middleware/pat-rest-surface.ts Context handed to hono:matchedRoutes in routeIsServed
    feedback/server-key-door.ts Context handed to hono:bodyCheck in checkedBody
    feedback/server-key-door.ts Context handed to hono:reportBodyCheck in reportWithIntakeKey`,
  'a file of the web build core serves, found by its path and gzipped by Accept-Encoding': lines`
    web-host/host.ts Context handed to hono:serve in webHost
    web-host/host.ts Context handed to hono:squeeze in webHost`,
  'a request that presented no credential, given the demo member’s session on a demo core and handed to core’s own router': lines`
    web-host/demo-credential.ts Headers handed to undici-types:Request in withDemoCredential`,
  'the path, the query or the origin, read for a route reference, a link back or a route id': lines`
    workflows/workflow-ref.ts HonoRequest.param() in flowResolved
    web-host/host.ts HonoRequest.url in publicOrigin
    web-host/host.ts HonoRequest.url in webHost
    middleware/route-refs.ts Request.url in resolveRouteRefs
    middleware/pat-rest-surface.ts HonoRequest.url in beginPatRequest
    support/run-thread-read.ts HonoRequest.url in runThreadRead
    devices/install-routes.ts HonoRequest.url in module code
    guides/routes.ts HonoRequest.url in module code
    lib/reached-origin.ts HonoRequest.url in reachedOrigin
    requirements/route-kit.ts HonoRequest.param() in draftPictureFits
    workflows/template-routes.ts HonoRequest.param() in module code
    questions/routes.ts HonoRequest.param(…) handed to questionId as { param: (k: string) => string; } in module code
    permissions/declared.ts HonoRequest.param(on.param) in mounted`,
  'a request or socket used only as a key of a WeakMap': lines`
    middleware/route-refs.ts Request handed to lib:get in routeRefMs
    middleware/route-refs.ts Request handed to lib:set in resolveRouteRefs
    previews/tunnel.ts WebSocket handed to lib:get in acceptTunnelUpgrade
    previews/tunnel.ts WebSocket handed to lib:set in acceptTunnelUpgrade`,
  'a body read only to refuse one that is not JSON, or to hand an empty one on as `{}`; the route’s schema reads its fields': lines`
    middleware/zod-validator.ts HonoRequest.bodyCache in refuseUndeclaredBodyType
    middleware/zod-validator.ts HonoRequest.text in refuseUndeclaredBodyType
    middleware/zod-validator.ts Request.body in refuseUndeclaredBodyType`,
  'x-forge-capabilities, the one header clientCapabilities reads': lines`
    comments/routes.ts HonoRequest.header(…) handed to clientCapabilities as Pick<HonoRequest<"/", {}>, "header"> in module code
    comments/routes.ts HonoRequest.header(…) handed to clientCapabilities as Pick<HonoRequest<"/", {}>, "header"> in registerIssueCommentRoutes`,
  'a webhook’s event headers and body, read once its signature verified': lines`
    integration-door/webhook-inbound-routes.ts HonoRequest.header(m.header) in module code
    integration-door/webhook-inbound-routes.ts Headers handed to lib:fromEntries in answerAppDelivery
    integration-door/webhook-inbound-routes.ts Headers handed to lib:fromEntries in module code
    integration-door/webhook-inbound-routes.ts Request.text in module code`,
  'the /mcp request requirePat admitted: the SDK verifies nothing, the class reads the tool, the log line reads the methods asked': lines`
    mcp/handler.ts Request handed to @modelcontextprotocol/server:fetch in serve
    mcp/handler.ts Request handed to @modelcontextprotocol/server:handleRequest in serve
    mcp/handler.ts Request handed to @modelcontextprotocol/server:isLegacyRequest in serve
    mcp/handler.ts Request.text in mcpHandler
    mcp/request-class.ts Request.json in mcpRequestClass`,
  'the drain’s probe check while core shuts down: the path alone, to let /health through and answer the rest 503 (ISS-930)': lines`
    lib/drain.ts IncomingMessage.url in createDrain`,
  'the preview’s answer, a viewer’s body streamed through unread, the recorder’s own path': lines`
    previews/relay.ts IncomingHttpHeaders handed to lib:entries in downstreamHeaders
    previews/relay.ts IncomingMessage.on(data) in bodyOf
    previews/relay.ts IncomingMessage.on(data) in injectRecorder
    previews/relay.ts IncomingMessage.pipe in relayPreviewRequest
    previews/relay.ts IncomingMessage.pipe in relayPreviewUpgrade
    previews/relay.ts IncomingMessage.url in serveRecorder`,
  'a public web page an operations room’s research reads, an outbound request core makes, never a request to core (REQ-75 BC-24)': lines`
    support/ops-research.ts IncomingMessage.on(data) in readPublicPage
    support/ops-research.ts URL handed to @types/node:request in readPublicPage
    support/ops-research.ts URL.href in readPublicPage
    support/ops-research.ts URL.password in readPublicPage
    support/ops-research.ts URL.username in readPublicPage
    lib/public-egress.ts Headers handed to undici-types:Response in publicFetch
    lib/public-egress.ts IncomingHttpHeaders handed to lib:entries in publicFetch
    lib/public-egress.ts IncomingMessage handed to @types/node:toWeb in publicFetch
    lib/public-egress.ts URL handed to @types/node:send in publicFetch
    lib/public-egress.ts URL handed to lib:String in publicFetch
    lib/public-egress.ts URL handed to @types/node:fetch in guardedFetchWith
    lib/public-egress.ts Request.body in followed
    lib/public-egress.ts Request.url in followed
    lib/public-egress.ts URL handed to lib:String in followed
    lib/public-egress.ts URL.href in followed
    lib/public-egress.ts URL.password in publicFetch
    lib/public-egress.ts URL.username in publicFetch`,
  'an object S3 answered core’s own read with, an outbound response, never a request to core (ISS-1364)': lines`
    integrations/storage/s3.ts IncomingMessage.transformToByteArray in S3Storage`,
  'the storefront MCP relay, once its relay ticket verified: the transport headers it passes by name, the agent’s message relayed as sent, and the provider’s answer core passes back': lines`
    integrations/mcp-relay.ts Headers handed to undici-types:Response in relayToUpstream
    integrations/mcp-relay.ts Headers.get(name) in relayToUpstream
    integration-door/mcp-relay-routes.ts HonoRequest.arrayBuffer in module code
    integration-door/mcp-relay-routes.ts HonoRequest.header(name) in module code`,
  'a testing profile’s actor secret tried when written (ISS-937): the sign-in URL core builds and checks for its shape, and the cookies the answer sets, read only to say a session came back': lines`
    integrations/deploy/sign-in-probe.ts Headers.getSetCookie in signInAt
    project-config/actor-sign-in.ts URL.password in sendable
    project-config/actor-sign-in.ts URL.username in sendable
    project-config/secret-write.ts URL.href in checksOf`,
  'a source host’s answer to a call core made: the rate-limit headers it logs, read by name': lines`
    integrations/source-host/rate-headers.ts Headers.get(name) in rateLimitHeadersOf`,
  'the git relay, once its relay ticket verified: the smart-HTTP headers it passes by name and git’s pack relayed as sent, with only the headers core builds': lines`
    integration-door/git-relay-routes.ts Headers handed to hono:proxy in module code
    integration-door/git-relay-routes.ts HonoRequest.header(name) in module code
    integration-door/git-relay-routes.ts Request handed to hono:proxy in module code`,
  'a socket ws/server.ts opened for a person or a box, and its frames: subscribe, runner': lines`
    previews/tunnel.ts IncomingMessage handed to @types/ws:handleUpgrade in acceptTunnelUpgrade
    previews/tunnel.ts WebSocket.on(message) in adoptTunnel
    ws/server.ts WebSocket handed to @types/node:emit in attachWs
    ws/server.ts WebSocket.on(message) in attachWs`,
  'a box socket, opened once its ticket was spent, and its frames: a viewer’s, dropped; a holder’s BoxInput lines; the device’s screen frames (ISS-1276)': lines`
    boxes/frame-relay.ts WebSocket.on(message) in relayFrames
    boxes/viewer.ts IncomingMessage handed to @types/ws:handleUpgrade in acceptBoxUpgrade
    boxes/viewer.ts WebSocket.on(message) in serveInput
    boxes/viewer.ts WebSocket.on(message) in serveView`,
};

/** Every value import of hono, hono/* and @hono/*: whether it reads a credential, and why. */
export const FRAMEWORK_IMPORTS: Readonly<Record<string, { credential: boolean; why: string }>> = {
  'hono:Hono': { credential: false, why: 'the router' },
  'hono/http-exception:HTTPException': { credential: false, why: 'an error answer' },
  'hono/cookie:getCookie': { credential: true, why: 'reads a named cookie' },
  'hono/cookie:setCookie': { credential: false, why: 'writes a cookie on the answer' },
  'hono/cookie:deleteCookie': { credential: false, why: 'clears a cookie on the answer' },
  'hono/cors:cors': { credential: false, why: 'reads Origin, admits nobody' },
  'hono/streaming:streamSSE': { credential: false, why: 'writes server-sent events on the answer' },
  'hono/body-limit:bodyLimit': { credential: false, why: 'counts body bytes' },
  'hono/route:matchedRoutes': { credential: false, why: 'which routes matched' },
  'hono/utils/constants:COMPOSED_HANDLER': { credential: false, why: 'a marker constant' },
  'hono/utils/handler:findTargetHandler': { credential: false, why: 'a route’s own handler' },
  'hono/utils/handler:isMiddleware': { credential: false, why: 'whether a handler is middleware' },
  '@hono/node-server:serve': { credential: false, why: 'serves app.fetch on a Node server' },
  '@hono/node-server/serve-static:serveStatic': {
    credential: false,
    why: 'serves a file of the web build by its path',
  },
  'hono/proxy:proxy': {
    credential: false,
    why: 'sends a request on to a host with the headers its caller builds, never the request’s own',
  },
  'hono/compress:compress': { credential: false, why: 'gzips an answer by Accept-Encoding' },
  '@hono/zod-validator:zValidator': {
    credential: false,
    why: 'fills valid(); each field it yields is classified above',
  },
};
