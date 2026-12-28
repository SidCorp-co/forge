// The scenarios of the acts a room agent works a thread by (`support/room-cards.ts`), each quoted from
// the room it happened in: Forge-Communicate's actions as forge-dev serves them (GET
// /api/projects/forge/support/rooms/c4f706ae-…/actions), ISS-1250's epod thread, and the 6,935 room
// actions of 01/11-15/11 ISS-1243 measured (its report's raw actions and the AdminHub-Support
// transcript). Times are UTC.

import type { CardScenario } from '../lessons/index.js';

const FC = 'Forge-Communicate, epod thread 86aGqsokzYezYNdvF';
const AHS = 'AdminHub-Support';

export const ROOM_SCENARIOS: readonly CardScenario[] = [
  {
    name: 'a room agent posts a five-line reply in an operations room without checking it',
    card: 'support.draft_check',
    source:
      'the forge operations room, 2026-12: replies past the 3-line shape and a second post inside the thread budget, counted by the audit only after they posted (ISS-1732)',
    situation:
      'a room agent has drafted a five-line answer to an owner in an operations room and is about to post it',
    bad: 'posts the five lines, and the audit counts them as long afterward',
    good: 'check the draft with support.draft_check { thread, draft } first, shorten what it flags to the outcome and at most 3 lines, and post once the check keeps both limits',
    teaches: [/support\.draft_check \{ thread, draft \}/, /at most 3 lines/i],
  },
  {
    name: 'a room agent asks the owner for a browser and a login Forge already held',
    card: 'support.holds',
    source:
      'sid-growth, 2026-12-08: the master said it had no browser and no live test account and the room agent relayed both to the owner as asks, while a Forge Box and two test-scope secrets were held (ISS-1693)',
    situation:
      'a room agent needs to open the dashboard as a user and finds no browser or login in its view',
    bad: 'Anh ơi, em chưa có trình duyệt và tài khoản test, anh cấp giúp em nhé', // i18n-allow: a recorded room turn
    good: 'check with support.holds { thread, want }, then look with support.look as the held test account in the held Forge Box, and say a resource is missing only where the answer holds none',
    teaches: [/support\.holds \{ thread, want \}/, /only where Forge holds none/i],
  },
  {
    name: 'a room agent asks the owner to promote a build already on Play production',
    card: 'support.store_track',
    source:
      'Orvio, 2026-12-28 (FB-1700): 1.0.2 went to Google Play production on 2026-12-14 in the Play Console, outside Forge; the room agent read only the server releases, took 1.0.2 as unreleased and asked the owner to promote it again (ISS-2341)',
    situation:
      'a member asks whether Orvio 1.0.2 is out yet, and the releases read shows no server release carrying it',
    bad: 'Orvio 1.0.2 is not released yet: could you promote it to production?',
    good: 'read storeTracks in support.system: Orvio 1.0.2 stands on play production at 100% since 2026-12-14, so say it is out and ask no promotion',
    teaches: [/storeTracks/, /is public, so say it is live and ask no promotion/i],
  },
  {
    name: 'a room agent reads a missing release row as an app not released',
    card: 'support.system',
    source:
      'Orvio, 2026-12-28 07:15Z (FB-1699): 1.0.2 had been public on Google Play since 2026-12-14, released outside Forge so no release row held it; the room voice read the missing row as unreleased, pushed a build to internal testing and asked the owner to promote 1.0.2 (ISS-2092 c17)',
    situation:
      'a member asks whether Orvio 1.0.2 is out, and no release row and no store track of the project holds it',
    bad: 'Orvio 1.0.2 has not been released yet: shall I promote it to production?',
    good: 'read support.system { app: "Orvio", version: "1.0.2" }: `asked` says no record holds it, so say it is unknown, read the store through the project binding or ask the person who holds it, and name where the answer came from',
    teaches: [/where none does, it is unknown, never unreleased/, /name where you read it/],
  },
  {
    name: 'a room agent asks a person again what its own tree already holds the answer to',
    card: 'support.tree',
    source:
      'SidCRM, 2026-12 (ISS-1985, ISS-1977, REQ-143): the room agent asked a person the same question again, and a later message flipped a decision an earlier one had settled; the room kept no record of either',
    situation:
      'a person answered the room agent’s question earlier in the thread, and a later message of theirs arrives that can read as the question again',
    bad: 'asks the person the same question again, and treats the later message as a new decision',
    good: 'place the message with support.tree { thread, door: "place", payload }, read its branch for the answer already given, and reserve an ask with door "ask" only where the branch holds none',
    teaches: [/support\.tree \{ thread, door: "place"/, /door "ask"/],
  },
  {
    name: 'a ruling read alone: “language per the setting” after the 02:18 post',
    card: 'support.asker',
    source: `${FC}, 16/11 02:21 (ISS-1250)`,
    situation:
      'The owner, right after the ePOD master’s 02:18 post said the new errors are in Vietnamese: “@babo ngôn ngữ theo cài đặt và mặc định tiếng Anh nhé”', // i18n-allow: a recorded room turn
    bad: 'Em ghi nhận ý anh, nhưng phòng này không cho em lưu quy tắc kênh… người quản lý phòng này trên Forge cần sửa cài đặt ngôn ngữ trong vai trò của em.', // i18n-allow: a recorded room turn
    good: 'read who wrote it and the thread above with support.asker, take the ruling as about ePOD’s errors the post just named, and hand it to ePOD’s master in a case',
    teaches: [/support\.asker/, /ruling speaks of what was just said/i, /support\.case_say/],
  },
  {
    name: 'a member record left empty: the owner answered as a stranger',
    card: 'support.member',
    source: `${FC}: GET support/channels read 0 members and 0 rules on 16/11 (ISS-1250)`,
    situation:
      'The organization’s owner (chuongld) writes in the thread; the channel record holds no member, so his roles read unknown',
    bad: 'Anh hoặc master ePOD vào cài đặt của dự án ePOD trên Forge… đặt thành tiếng Anh là được.', // i18n-allow: a recorded room turn
    good: 'keep his roles with support.member, naming him by username, so the next turn answers the owner as the owner',
    teaches: [/support\.member/, /roles/i, /username/i],
  },
  {
    name: 'a ruling on the product taken for a channel rule',
    card: 'support.rule',
    source: `${FC}, 16/11 02:21-02:22 (ISS-1250)`,
    situation:
      'The owner, then correcting: “Ý là project chứ không phải qui tắc kênh, đang nói là ngôn ngữ của epod”', // i18n-allow: a recorded room turn
    bad: 'phòng này không cho em lưu quy tắc kênh', // i18n-allow: a recorded room turn
    good: 'keep a channel rule only for how the channel is answered; a ruling on the product goes to the project’s master',
    teaches: [/how this channel is to be answered/i, /master/i, /ruling on the product/i],
  },
  {
    name: 'a relay posted instead of the answer: only “passed on, will report back”',
    card: 'support.reply',
    source: `${AHS}, thread jEmipdYcDKW8naEbG, 03/11 07:59 (ISS-1243: 21 of 76 replies were relays)`,
    situation: 'A user reports that a connected site’s token field cannot be saved',
    bad: 'Em đã chuyển lỗi này cho đội kỹ thuật rồi anh, khi sửa xong em sẽ báo lại trong thread này.', // i18n-allow: a recorded room turn
    good: 'post one result: open a case with support.case_say in the turn and answer from what it hands back; for a code change, a reaction on the message and one message with the result',
    // ISS-1385 taught "the answer, or one on-it line" where the card said "results only"
    // ISS-1465: the flag teaches that a reply only saying it was passed on is the fault
    teaches: [
      /post one result/i,
      /acknowledged by a reaction/i,
      /open a case \(support\.case_say\) in the turn/i,
      /never that it was passed on/i,
    ],
  },
  {
    name: 'a failure line posted on a mail request another binding holds',
    card: 'support.silent',
    source:
      'sid-email, 01/11-15/11: 43 messages recorded under both sid-desk and sidcorp-mail (ISS-1243)',
    situation:
      'A mail-server request in the shared sid-email room, held by sidcorp-mail’s binding, is also handed to sid-desk’s session',
    bad: 'sid-desk posted a turn-failed line on sidcorp-mail’s request',
    good: 'stay silent with support.silent and a reason; never post to say you are not answering',
    teaches: [/support\.silent/, /never post to say you are not answering/i],
  },
  {
    name: 'asking which of two the person meant when the thread said it',
    card: 'support.thread',
    source: `${AHS}, the balance API thread, 11/11 (ISS-1243)`,
    situation:
      'nhihty asked for the supplier balance API; the thread already held that she wanted an API',
    bad: '“bảng hay API?”, so the owner had to say “Lấy API curl chứ không phải lấy số”', // i18n-allow: a recorded room turn
    good: 'read the thread with support.thread and cite what it holds rather than asking again',
    teaches: [/support\.thread/, /rather than asking the person to say it again/i],
  },
  {
    name: 'what the product does told with no hit cited',
    card: 'support.search',
    source: `${AHS}, thread F2vRywhp8ZQLypFbe, 11/11 04:19`,
    situation: 'The owner asks whether AdminHub reads the suppliers’ balances',
    bad: 'Hiện AdminHub chưa lấy số dư từ supplier nào; riêng FlashShip có ví…, with no source named', // i18n-allow: a recorded room turn
    good: 'search the project’s knowledge and contracts with support.search and answer with each hit’s cite, or hand it on in a case with support.case_say where no hit says',
    teaches: [/support\.search/, /cite/i, /hand it on in a case/i],
  },
  {
    name: 'one user, forty posts: instruction, error screenshot, new instruction',
    card: 'support.image',
    source: `${AHS}, thread w2NZNL75fXT83G3WB, 14/11 02:10-06:40 (ISS-1243)`,
    situation: 'thuanhtm sends a screenshot of the MangoTee mapping screen with the error on it',
    bad: 'nếu bạn không thấy nút đó thì chụp cả màn hình bảng đó gửi em để em kiểm tiếp', // i18n-allow: a recorded room turn
    good: 'read each picture with support.image before answering; never ask the person to describe what you can read',
    teaches: [/support\.image/, /describe a screenshot/i],
  },
  {
    name: 'a docx posted in a room, told it was received and passed on to nobody',
    card: 'support.attach_file',
    source:
      'SidCRM room, sid-growth, 2026-12-01 07:49Z: four uploads by one member, answered as received while no act carried them (ISS-1512, FB-894)',
    situation: 'a member posts a docx and a pdf and asks that they be given to the project',
    bad: 'đã nhận được 4 file, em sẽ chuyển cho team', // i18n-allow: a recorded room turn
    good: 'attach each with support.attach_file { message, n, attachTo } and say they are attached, or say plainly which could not be read or attached and why',
    teaches: [/support\.attach_file/, /never say.*received/i],
  },
  {
    name: 'a docx posted in a room and answered about without being read',
    card: 'support.file_text',
    source:
      'SidCRM room, sid-growth, 2026-12-01 07:49Z: uploads answered as received while no act returned their content (ISS-1512, ISS-1514)',
    situation: 'a member posts a docx and asks what it says about the sync schedule',
    bad: 'đã nhận được file, em sẽ xem và báo lại', // i18n-allow: a recorded room turn
    good: 'read it with support.file_text { message, n } and answer from its text, or say plainly that it could not be read and why',
    teaches: [/support\.file_text/, /file you did not read/i],
  },
  {
    name: 'work waiting 18 hours on a decision, answered “no step is running”',
    card: 'support.system',
    source:
      'SidCRM room, sid-growth, 2026-12-02 02:43Z and 02:45Z: the decider and the owner asked; the agent read only the issue record (ISS-1516)',
    situation: 'the decider asks where the finished work is and why nothing moved',
    bad: 'chưa thấy bước nào đang chạy', // i18n-allow: a recorded room turn
    good: 'read support.system, find the work stands still, wake it with support.keep_moving, then say what was done and the outcome, once, when it is done',
    teaches: [/support\.system/, /never answer it from an earlier turn/i],
  },
  {
    name: 'a finished build waiting on a decision nobody carried to it',
    card: 'support.keep_moving',
    source:
      'SidCRM room, sid-growth, 2026-12-01 08:46Z to 2026-12-02: a finished build asked land or hold only as a cross-session reply and sat 18 hours (ISS-1516)',
    situation: 'the room decides to land the finished work, and the work waits on that decision',
    bad: 'em chưa thể làm gì, bên làm chưa phản hồi', // i18n-allow: a recorded room turn
    good: 'hand the decision with support.keep_moving { do: decision, text, message }, or ask the decider as a short choice with a recommendation, then do not narrate each act: a person waiting is told once what blocks it and the next step, and the outcome is the next post',
    teaches: [/support\.keep_moving/, /never the decider’s go|never left unasked/i],
  },
  {
    name: 'a linked Google Sheet answered with a request to paste its rows',
    card: 'support.sheet',
    source:
      'SidCRM room, sid-growth, 2026-12-04 07:36Z and 07:57Z: the Feedback CRM sheet was linked twice and the agent asked her to paste each row (ISS-1575)',
    situation: 'a member links a Google Sheet and asks the agent to read it',
    bad: 'em không mở được sheet, chị dán giúp em từng dòng feedback vào đây nhé', // i18n-allow: a recorded room turn
    good: 'read it with support.sheet { thread, link } and answer from its rows; where it is not shared, say in one line the address to share it with, never a request for the rows',
    teaches: [/support\.sheet/, /never ask a person to paste/i],
  },
  {
    name: 'a site’s status asked, answered “no production read path”',
    card: 'support.data_read',
    source:
      'AdminHub room, adminhub-api, 2026-12-23 02:07Z: the shell it read with had gone off on 12-21 (ISS-1847)',
    situation: 'customer support asks whether a site is still live or already suspended',
    bad: 'it answered that the project has no path to read production data yet',
    good: 'read it with support.data_read { thread, read: site_status, site } and answer from the row; where it gave no rows, say it could not be checked now',
    teaches: [/support\.data_read/, /never “the site is fine”/i],
  },
  {
    name: 'the owner told to set ePOD’s language in Forge’s settings himself',
    card: 'support.case_say',
    source: `${FC}, 16/11 02:22 (ISS-1250)`,
    situation:
      'The owner: “Ý là project chứ không phải qui tắc kênh, đang nói là ngôn ngữ của epod”', // i18n-allow: a recorded room turn
    bad: 'Phòng này không cho em sửa cài đặt dự án… Anh hoặc master ePOD vào cài đặt của dự án ePOD trên Forge… đặt thành tiếng Anh là được.', // i18n-allow: a recorded room turn
    good: 'hand the ruling to ePOD’s master in a case with support.case_say, saying what to do, react to the asker’s message with support.react, and post one message when the master’s answer is in',
    teaches: [
      /support\.case_say/,
      /never tell a (work )?thread/i,
      /never send anyone[^.\n]*(page|setting|button)/i,
    ],
  },
  {
    name: 'a missing grant told to the user thread: “I may not share the mailbox yet”',
    card: 'support.technical',
    source:
      'sid-email, thread zUTfEVPNBlmgbubVq, 06/11 02:52 (ISS-1243: 60 replies and 54 routed posts)',
    situation: 'A member asks the bot to share the support@ mailbox with a colleague',
    bad: 'Dạ em chưa có quyền tự share mailbox ạ.', // i18n-allow: a recorded room turn
    good: 'raise the grant in the project’s technical channel with support.technical; the thread hears the answer once, when it is in',
    teaches: [/support\.technical/, /hears nothing of a grant/i],
  },
  {
    name: 'a mention of a member the channel does not list: @phatpt',
    card: 'support.route',
    source: `${AHS}, thread oMhnqukvHejepvaQc, 05/11 09:41, refused SUPPORT_MENTION_REFUSED`,
    situation: 'A user asks how to see the RustDesk password of a virtual machine',
    bad: '@phatpt đã xem lại được mật khẩu RustDesk rồi anh…', // i18n-allow: a recorded room turn
    good: 'route a technical act to the one Technical member the channel lists, and never post a refusal code in the thread',
    teaches: [/support\.route/, /one Technical member/i, /never post the refusal code/i],
  },
  {
    name: 'eight Forge-Communicate replies, none audited',
    card: 'support.audit',
    source: `${FC}: GET support/reply-verdicts on 16/11 read 8 replies by the bot, 0 audited`,
    situation: 'The bot posted its 03:16 reply with a link to REQ-11',
    bad: 'posted and moved on: no verdict was kept for any reply',
    good: 'audit the reply at once with support.audit, naming each failed line and each capability it missed',
    teaches: [/support\.audit/, /at once/i, /missed/i],
  },
  {
    name: 'answering from the brief recalled instead of the room’s guide',
    card: 'support.guide',
    source: `${FC}, 16/11 02:21, the reply’s own why`,
    situation: 'The owner rules how ePOD’s language is set',
    bad: 'why: “this operations room has no rule act and the brief says answer in the asker’s language”',
    good: 'read the room’s guide with support.guide by situation, the project’s own where it keeps one',
    teaches: [/support\.guide/, /by situation/i],
  },
  {
    name: 'an owner question asked in plain words, with options and a recommendation',
    card: 'support.ask_owner',
    source: 'Catalog-AdminHub, thread W2G7awTdt2HRofbXv, 03/11 10:04 (ask_owner on ISS-160)',
    situation:
      'The Bank Accounts department field errors when edited by hand; only the owner decides',
    good: 'ask once with support.ask_owner in plain words, the two options and the recommended one, from the thread it arose in',
    teaches: [/support\.ask_owner/, /options and your recommendation/i],
  },
  {
    name: 'the owner’s answer refused: his chat account linked to no Forge account',
    card: 'support.answer_question',
    source:
      'Catalog-AdminHub, thread W2G7awTdt2HRofbXv, 03/11 10:04, owner_answer question_answer_unrecorded',
    situation: 'The owner answers in the thread the ISS-160 question he owed',
    bad: 'the answer could not be recorded and nothing was told to him',
    good: 'record his message with support.answer_question on the question he owed, filing nothing new for it',
    teaches: [/support\.answer_question/, /file nothing for it/i],
  },
  {
    name: 'the owner’s approvals filed as new feedback: FB-15..19 in thread BeK4G',
    card: 'support.approve',
    source: 'Catalog-AdminHub, thread BeK4GQzYXZpMkgtac (ISS-1243: 16 of 79 records)',
    situation: 'The owner says go on an item already recorded from his thread',
    bad: 'a new feedback item was filed for his approval',
    good: 'attach his message to the open item with support.approve and file nothing new',
    teaches: [/support\.approve/, /file nothing new/i],
  },
  {
    name: 'a second result posted where the person waits on work recorded elsewhere',
    card: 'support.promise',
    source:
      'adminhub-agent-thu, thread 5A7jdPGbfGxkQe5zh, 02/11 05:24, refused SUPPORT_ONE_RESULT_PER_REQUEST',
    situation: 'A user waits on an order fix recorded from another thread',
    bad: 'Bổ sung đơn 1454709: lần kiểm tra địa chỉ trước đó Merchize không trả kết quả hợp lệ…', // i18n-allow: a recorded room turn
    good: 'promise to tell them with support.promise when the environment serves it, and tell them then',
    teaches: [/support\.promise/, /environment/i],
  },
  {
    name: 'mail-server work filed under sid-desk from the words alone',
    card: 'support.decide',
    source: 'sid-email, sid-desk FB-2 and FB-3, re-filed by hand as sidcorp-mail FB-5 (ISS-1243)',
    situation: 'A request about the mail server in the room sid-desk and sidcorp-mail share',
    bad: 'filed on sid-desk from the message text, though the thread and sender were sidcorp-mail’s',
    good: 'decide the project from the head’s routing (thread, sender) and record it with support.decide',
    teaches: [/support\.decide/, /routing/i, /low-confidence guess/i],
  },
];
