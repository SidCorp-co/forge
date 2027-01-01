// The scenarios of the acts a room agent does the work by and of the operations room's acts
// (`support/work-cards.ts`, `support/ops-cards.ts`), quoted from the rooms they happened in: the room
// actions of 01/11-15/11 ISS-1243 measured, and Forge-Communicate's as forge-dev serves them. A post a
// master made in a room reads there as the room's bot, so a room act's scenario may quote one. Times
// are UTC. An act with no recorded situation has none yet: a scenario is never invented.

import type { CardScenario } from '../lessons/index.js';

const FC = 'Forge-Communicate, epod thread 86aGqsokzYezYNdvF';
const AHS = 'AdminHub-Support';

export const ROOM_WORK_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'the room told it cannot read feedback, and that nobody is on',
    card: 'support.feedback',
    source: `${FC}, 15/11 15:36 (ISS-1250, ISS-1243 item 11)`,
    situation: 'The owner: “@babo Check tình trạng project feedback xem”', // i18n-allow: a recorded room turn
    bad: 'Anh ơi, phòng này chưa được cấp quyền đọc danh sách feedback… Lưu ý: dự án Forge hiện không có master trực…', // i18n-allow: a recorded room turn
    good: 'read the project’s feedback with support.feedback and, once it has an outcome, say that, or hand the read to its master in a case',
    teaches: [/\bread\b[^.\n]*\bfeedback\b/i, /once it has an outcome/i, /support\.case_say/],
  },
  {
    name: 'asking which project instead of reading the room’s projects',
    card: 'support.projects',
    source: `${FC}, 15/11 15:36`,
    situation: 'The owner asks for “project feedback” without naming the project',
    bad: 'Hoặc anh cho em biết dự án nào, em kiểm tra giúp các issue và requirement đi kèm.', // i18n-allow: a recorded room turn
    good: 'read support.projects and name the project by its slug in the next read',
    teaches: [/support\.projects/, /slug/i],
  },
  {
    name: 'the Google-connect requirement named by its key and title',
    card: 'support.requirements',
    source: `${FC}, 16/11 03:16 (the reply’s link is the web-link scenario)`,
    situation: 'The owner: “@babo Cho tôi xin link requirement cái connect google”', // i18n-allow: a recorded room turn
    good: 'read support.requirements and name it by its key and title, its state, and a link on the web app',
    teaches: [/support\.requirements/, /key and title/i, /never the API host/i],
  },
  {
    name: 'a person-facing link on the API host',
    card: 'support.requirements',
    source: `${FC}, 16/11 03:16 (ISS-1250)`,
    situation: 'The owner asks for the link to ePOD’s Google-connect requirement',
    bad: 'https://forge-dev-api.sidcorp.co/projects/epod/requirements/REQ-11',
    good: 'give the link on the web app, /projects/epod/requirements/REQ-11 on its host, never the API host',
    teaches: [/opens the web app/i, /never the API host/i],
  },
  {
    name: 'an issue’s state told from its notes and handoffs, the latest round named',
    card: 'support.issues',
    source: 'Forge-Communicate, thread XQHEiGjSv8HTytmpY, 09/11 02:16',
    situation:
      'A member: “Các requirement và feedeback trên forge đã được xử lý xong trong đợt hôm qua chưa”', // i18n-allow: a recorded room turn
    good: 'read support.issues and answer from each issue’s notes and handoffs, and who owes a parked one',
    teaches: [/support\.issues/, /notes and handoffs/i],
  },
  {
    name: 'a question the owner owes sent to him to click, after the work settled it',
    card: 'support.owner_forge_act',
    source: `${FC}, 16/11 03:15, the ePOD master’s post (ISS-1250)`,
    situation:
      'The Varnish step the open Forge question asked about is done and live; the question still waits on the owner',
    bad: 'Câu hỏi cũ về việc này trên Forge (Thêm varnish vào job deploy) chỉ chủ dự án bấm chọn được — bấm "Thêm varnish vào job deploy forge-ops" là đóng.', // i18n-allow: a recorded room turn
    good: 'offer to settle it as him with support.owner_forge_act once he says so; never send him to a button',
    teaches: [/support\.owner_forge_act/, /never answer with a page to open or a button to press/i],
  },
  {
    name: 'the owner’s order to configure a protected production key, with no ruling to record it',
    card: 'support.owner_forge_act',
    source: 'adminhub-fe ISS-164, the owner’s order in its room (ISS-1431, found in ISS-1429)',
    situation:
      'A run is refused a protected production key, and the owner says in the room: “config giùm cái đi”', // i18n-allow: a recorded room turn
    good: 'record his ruling on the issue as his with support.owner_forge_act, act issue.rule_production, naming the act and the production environment',
    teaches: [/issue\.rule_production/, /ruling: \{ act, environment \}/, /citing their message/i],
  },
  {
    name: 'the owner’s word to run a real sync on staging, with no act to record it',
    card: 'support.owner_forge_act',
    source: 'FB-886, REQ-109 BC-1 (ISS-1503)',
    situation:
      'The owner says in the room: run a real sync for one PO on stg before opening the release; a relay of it is no word of his',
    good: 'record his ruling on the issue as his with support.owner_forge_act, act issue.rule, naming the act and the non-production environment',
    teaches: [/issue\.rule\b/, /ruling: \{ act, environment \}/, /citing his message/i],
  },
  {
    name: 'a cause stated before any check: “this is a defect to be fixed”',
    card: 'support.run',
    source: `${AHS}, thread ivSoBYdANvZAyCx6B, 11/11 10:40`,
    situation: 'thuanhtm: tracking is on the sheet since 11:30 and the Hub has not read it',
    bad: 'Tracking có trên sheet từ 11h30 thì đến giờ Hub đã phải đọc về rồi, nên đây là lỗi cần kỹ thuật kiểm.', // i18n-allow: a recorded room turn
    good: 'diagnose with support.run on a check support.tools lists, and say only what it confirmed',
    teaches: [/support\.run/, /before you say what it is/i, /unchecked/i],
  },
  {
    name: 'Catalog’s logs said unreadable though catalog-api is a followed project',
    card: 'support.read',
    source: 'Catalog-AdminHub, thread uC8ZTEej20VI3Ch1P, 13/11 02:43 (ISS-1243 item 11)',
    situation: 'The owner asks why deploying a design to DP hangs',
    bad: '…em không có quyền đọc log hay dữ liệu của Catalog nên chưa kiểm được phía đó.', // i18n-allow: a recorded room turn
    good: 'run a production read the brief lists with support.read before saying it cannot be read',
    teaches: [/support\.read/, /before trying the reads your brief lists/i],
  },
  {
    name: 'the feature decider asked to reply “ok” before her own request is filed',
    card: 'support.record',
    source: `${AHS}, thread w2NZNL75fXT83G3WB, 09/11 10:32 (ISS-1243: 11 posts)`,
    situation:
      'anhhtt, who decides AdminHub features: “Bổ sung thêm gửi đơn qua API sup MangoTee trên adminhub giúp c nha”', // i18n-allow: a recorded room turn
    bad: 'Chị trả lời "ok" là em chuyển đi ngay.', // i18n-allow: a recorded room turn
    good: 'file it with support.record on the owning project and cite her own request with support.agree at once',
    teaches: [/support\.record/, /support\.agree at once/i],
  },
  {
    name: 'a decider’s own request refused as agreement: SUPPORT_AGREEMENT_BEFORE_PROPOSAL',
    card: 'support.agree',
    source: `${AHS}, thread w2NZNL75fXT83G3WB, 09/11 10:31-10:32, routed to Forge as FB-593`,
    situation: 'support.record gave proposal 57YMQQ for anhhtt’s MangoTee request',
    bad: 'support.agree citing her request was refused, so the bot asked her to say ok',
    good: 'cite the asker’s own request with support.agree; their own request is the agreement',
    teaches: [/support\.agree/, /own request/i],
  },
  {
    name: 'a morning check with nothing to say answered null',
    card: 'support.check_result',
    source: `${AHS}, check:morning-check:2026-11-03, 03/11 04:01`,
    situation: 'The scheduled morning check is handed to the agent',
    good: 'answer support.check_result with finding null, posting nothing',
    teaches: [/support\.check_result/, /null when nothing needs saying/i],
  },
  {
    name: 'a release said live with no release read: SUPPORT_LIVE_CLAIM_UNREAD',
    card: 'support.releases',
    source: 'Catalog-AdminHub, thread BeK4GQzYXZpMkgtac, 12/11 05:29',
    situation: 'The owner asks what the two MangoTee line fields are for',
    bad: '…nên lên production không đổi hành vi cho tới khi có người bật.', // i18n-allow: a recorded room turn
    good: 'say live only once support.releases or support.deployment read it in the turn, told as live, not live yet or when',
    teaches: [
      /support\.releases/,
      /only once it is live \(support\.releases, support\.deployment\)/i,
    ],
  },
  {
    name: 'a fix on the production branch, its deploy unread',
    card: 'support.deployment',
    source: 'adminhub-agent-thu, thread 3Jv9Hm9My7Js9wifY, 02/11 05:24',
    situation: 'A user asks why order 1454838 was marked Invalid',
    bad: 'Bản sửa lỗi này đã vào nhánh production lúc 10:52 hôm nay, mình chưa xác nhận được đã deploy hay chưa.', // i18n-allow: a recorded room turn
    good: 'read support.deployment for the target and say what it reads as live or not live yet',
    teaches: [/support\.deployment/, /live or not live yet/i],
  },
  {
    name: 'the owner’s answer unrecorded: his chat account linked to no Forge account',
    card: 'support.link',
    source:
      'Catalog-AdminHub, thread W2G7awTdt2HRofbXv, 03/11 10:04, owner_answer question_answer_unrecorded',
    situation:
      'The owner answers the ISS-160 question in the thread; his chat account is not linked',
    bad: 'the answer was dropped with nothing said to him',
    good: 'give him the link page support.link hands, and make the act once he has linked',
    teaches: [/support\.link/, /once/i],
  },
  {
    name: 'adminhub-api 0.19.0 asked of the owner three times after he approved',
    card: 'support.release_decision',
    source:
      'ISS-1206: adminhub-api 0.19.0, 10/11, the owner: “is it making more work for me, when I already approved?”',
    situation: 'The owner says go on adminhub-api 0.19.0 in his room',
    bad: 'the bot asked him again to approve it on the web',
    good: 'record his go with support.release_decision at once, reading the version from his words',
    teaches: [/support\.release_decision/, /never answer with “approve it on the web”/i],
  },
  {
    name: 'adminhub-api 0.27.0: the owner’s go dropped, his chat account no Forge account',
    card: 'support.release_decision',
    source: 'FB-730 (ISS-1313): adminhub-api 0.27.0, 18/11, message 2Pzx2SDz78PWXxSd7',
    situation: 'The owner says go on a release; his chat account maps to no Forge account',
    bad: 'the go was refused OPS_ASKER_UNMAPPED and dropped, and the refusal named a link to ask him for',
    good: 'record it with support.release_decision: it is kept and nothing is decided yet; react to his message, post nothing to the room, and tell him alone, once, the one setup step the reply names, never that his go counted',
    teaches: [/nothing decided yet/i, /never ask him to link anything/i],
  },
  {
    name: 'a fix the room grants left to the owner: “I cannot install it on the live system”',
    card: 'support.tools',
    source: `${AHS}, thread w2NZNL75fXT83G3WB, 14/11 02:14`,
    situation: 'A new AdminHub release needs its supplier lines synced on MangoShao',
    bad: 'Dạ bản mới đã lên đủ cả hai phần…; em không tự cài trên hệ thật được, anh làm 3 bước này trên MangoShao:', // i18n-allow: a recorded room turn
    good: 'read support.tools first and pick the check or fix it lists before saying it cannot be done',
    teaches: [/support\.tools/, /before reading what this room grants/i],
  },
  {
    name: 'a member the channel does not list mentioned for a route: @phatpt',
    card: 'support.channel',
    source: `${AHS}, thread oMhnqukvHejepvaQc, 05/11 09:41, refused SUPPORT_MENTION_REFUSED`,
    situation: 'The answer needs someone who may open the machine’s RustDesk',
    bad: '@phatpt đã xem lại được mật khẩu RustDesk rồi anh…', // i18n-allow: a recorded room turn
    good: 'read support.channel and follow the members and routes this group’s record holds',
    teaches: [/support\.channel/, /group’s own record/i],
  },
  {
    name: 'one answer on MangoTee lines posted afresh in two threads nine seconds apart',
    card: 'support.common_issue',
    source: `${AHS} w2NZNL75fXT83G3WB 04:56:25 and Catalog-AdminHub BeK4GQzYXZpMkgtac 04:56:34, 12/11`,
    situation: 'The MangoTee per-country lines were asked about in two threads',
    bad: 'the same release and line setup was explained afresh in each thread',
    good: 'keep it once with support.common_issue naming both threads, the question and its answer',
    teaches: [/support\.common_issue/, /every thread it was asked in/i],
  },
  {
    name: 'an announcement mentioning two people and asking them to type OK',
    card: 'support.announce',
    source: 'sid-email, 12/11 05:19, a master’s announcement',
    situation: 'Two mail-server changes wait on the owner’s and thanhnh’s go',
    bad: '@chuongld @thanhnh Xin OK cho 2 thay đổi trên máy chủ mail… Anh trả lời "OK" trong thread thì agent mới chạy', // i18n-allow: a recorded room turn
    good: 'ask in the thread it belongs to; an announcement is news for everyone, mentioning nobody',
    teaches: [/support\.announce/, /mentioning nobody/i],
  },
  {
    name: 'the owner asked to type a set word before an act runs as him',
    card: 'support.owner_consent',
    source: 'sid-email, 12/11 05:19, a master’s announcement',
    situation: 'Acts on the mail server wait on the owner’s consent',
    bad: 'Anh trả lời "OK" trong thread thì agent mới chạy', // i18n-allow: a recorded room turn
    good: 'read his consent from his own plain words and record it with support.owner_consent',
    teaches: [/support\.owner_consent/, /plain words are his agreement/i],
  },
  {
    name: 'the owner asked for another token for forge-ops',
    card: 'support.owner_sign_in',
    source: `${FC}, 16/11 06:59, a master’s post refused SUPPORT_INTERNAL_CODE`,
    situation: 'The GitLab account ePOD releases with answers “Your account has been blocked”',
    bad: 'Đề xuất: mở khoá tài khoản đó trên GitLab, hoặc cấp một token khác cho forge-ops.', // i18n-allow: a recorded room turn
    good: 'give him the sign-in link support.owner_sign_in hands; never ask him for a password or token',
    teaches: [/support\.owner_sign_in/, /password or token/i],
  },
  {
    name: 'the owner told to fill the MangoTee lines himself',
    card: 'support.owner_act',
    source: `${AHS}, thread w2NZNL75fXT83G3WB, 12/11 04:56`,
    situation: 'The release needs the MangoTee account’s lines filled on Canawan',
    bad: '@chuongld anh khai giúp hai line đó trên tài khoản MangoTee Canawan ạ', // i18n-allow: a recorded room turn
    good: 'make the act as him with support.owner_act where he asks it in his own room, and tell him the product’s answer',
    teaches: [/support\.owner_act/, /his own room/i],
  },
  {
    name: 'a move refused SUPPORT_ABILITY_NOT_GRANTED, its grant explained',
    card: 'support.move_issue',
    source: 'Catalog-AdminHub, thread BeK4GQzYXZpMkgtac, 11/11 14:46',
    situation: 'A member asks to move an issue in a room not granted deliver',
    bad: 'the refusal’s “grants it in Project settings → Integrations” was the next thing the thread heard',
    good: 'move it with support.move_issue as the asker where granted; refused, hand it on rather than explain',
    teaches: [/support\.move_issue/, /refused by name/i],
  },
  {
    name: 'a command refused for a grant the room does not hold',
    card: 'support.command',
    source: 'agenfold, thread TQFefb6LNLKFbpj25, 06/11 11:53, refused SUPPORT_ABILITY_NOT_GRANTED',
    situation: 'A problem on a host is looked at with a command in a room not granted run_commands',
    bad: 'support.command was tried where a check or read the room grants answers the same',
    good: 'use a check or read the room grants first; a command’s change waits for a confirmer’s go',
    teaches: [/support\.command/, /check or a read the room grants/i],
  },
  {
    name: 'a requirement drafted and told as waiting on the owner, not agreed',
    card: 'support.draft_requirement',
    source: 'Catalog-AdminHub, thread GEGHZd2DNDaed4tJz, 12/11 06:57, a master’s post',
    situation: 'The owner asked for a log of API-key use',
    good: 'draft it and tell the member it waits on the people who agree it',
    teaches: [/support\.draft_requirement/, /a draft decides nothing/i],
  },
  {
    name: 'supplier API docs asked for, the public pages never read',
    card: 'support.research',
    source: `${AHS}, thread F2vRywhp8ZQLypFbe, 11/11 04:18-04:19`,
    situation: 'A member: “@babo tìm api docs mấy supplier api xem có đề cập không nhé”', // i18n-allow: a recorded room turn
    bad: 'Em chưa đọc được trang docs bên ngoài từ chỗ em, nên đã chuyển đội kỹ thuật tra docs…', // i18n-allow: a recorded room turn
    good: 'read each public docs page with support.research and answer naming the page',
    teaches: [/support\.research/, /naming the page/i],
  },
  {
    name: 'a role a member was told to hold, asked of them again: BC-10',
    card: 'POST /api/projects/:id/support/master-members',
    source:
      'BC-10, judge round 2: a master had no door to write a role, and the next turn asked who held it again',
    situation: 'A person says what a member is for in a group of the project',
    bad: 'the role stayed in the turn, and a later turn or room asked the same question again',
    good: 'record it once with the group, the member’s chat username and roles; later turns read it as records',
    teaches: [/record it once/i, /chat username/i],
  },
  {
    name: 'a decider’s go said in a room its master voices, recorded by no door: ISS-2199',
    card: 'POST /api/projects/:id/support/master-release-decisions',
    source:
      'FB-1316 (sidpeak master, 2026-12-24): a declared decider said go on 0.80.0 and 0.81.0 in a voiced room, production stayed on 0.79.0 for three days',
    situation: 'A declared decider says go on a release in a room the master voices',
    bad: 'the master had no room session to record it and asked the orchestrator to approve on the decider’s go',
    good: 'record it with the voiced room, the decider’s own message and the whole version; the release moves as for a session’s record',
    teaches: [/record it at once/i, /whole `version`/i],
  },
  {
    name: 'an admin’s typed ruling in a room its master voices, recorded by no door: ISS-2354',
    card: 'POST /api/projects/:id/support/master-rulings',
    source:
      'FB-1750 (sidcorp-mail master, 2026-12-29): a project admin typed ok for a production act in a voiced room; support.owner_forge_act refused the master SUPPORT_NOT_THE_ROOM_SESSION and the protected key stayed withheld',
    situation:
      'A project admin says a run may use a protected key on production, in a room the master voices',
    bad: 'the master tried the room session’s act, was refused, and was left to ask the admin again or send them to the issue page',
    good: 'record it with the voiced room, the admin’s own message, the open issue and the ruling; the run then reads the key',
    teaches: [/record it at once/i, /issue\.rule_production/],
  },
  {
    name: 'a production act the project’s policy holds, sent to a page for approval: ISS-2418',
    card: 'POST /api/projects/:id/support/tier-approvals',
    source:
      'ISS-2418 judge at 0.4.0-dev.1200: an admin named the acts in a room, the agent recorded a ruling, and both acts were still refused TIER_ACT_EXCEEDS',
    situation:
      'A production act is refused TIER_ACT_EXCEEDS under a project policy that asks approval',
    bad: 'the agent sent the person to the approvals page, or recorded a ruling the tier check never read',
    good: 'ask the person in the room for their word naming the resource, record it at tier-approvals, and make the call again',
    teaches: [/ask them in the room/i, /make the same call again/i],
  },
  {
    name: 'what a room told a master kept in a memory no later turn read: BC-10',
    card: 'POST /api/projects/:id/support/master-notes',
    source:
      'BC-10, judge round 2: a room’s standing fact was kept in a private memory the next session never read',
    situation: 'Something about a room will matter in a later turn',
    bad: 'the fact went to a private memory, and the next turn asked the room again',
    good: 'write one short note on the group, which the context door reads back to every later turn',
    teaches: [/one short note/i, /context door/i],
  },
  {
    name: 'a master posts a seven-line report and a question with no block to a room unchecked: ISS-2045',
    card: 'POST /api/projects/:id/support/master-draft-checks',
    source:
      'ISS-2045 judge 2026-12-23: none of 34 posting sessions opened the room-reply guide and the draft check refused masters',
    situation: 'A master drafts a post to a room, a report or a question to a person',
    bad: 'it posted seven lines, and a question under a background paragraph, without reading either against the shape',
    good: 'read the draft at the master draft door, shorten it, put the question in one block with a recommendation, then post',
    teaches: [/draft/i, /one block/i],
  },
];
