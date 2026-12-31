export { rocketchatIntegration } from './adapter.js';
export {
  type AttachmentFetch,
  type AttachmentFetchFailure,
  fetchAttachment,
  fetchAttachmentBytes,
} from './attachment-fetch.js';
export {
  activeRocketChatBinding,
  isRocketChatConnection,
  type ProjectDevRoom,
  type ProjectThread,
  projectDevRoomsOf,
  projectThreadsOf,
  rocketChatBindingOfProject,
} from './binding.js';
export {
  type ActiveConnection,
  type ConnectionListening,
  connectionListening,
  rocketChatManager,
  startRocketChatManager,
  stopRocketChatManager,
} from './connection-manager.js';
export type { RocketChatDdpClient, RocketChatIncomingMessage } from './ddp-client.js';
export { directRoomFor, openDirectRoom } from './direct-room.js';
export {
  type ChatReadRefusal,
  describeHistoryFailure,
  type HistoryFailure,
  type HistoryFailureKind,
  isHistoryFailure,
} from './history-failure.js';
export { decideSkip, versionedKey } from './inbound-gate.js';
export { type LiveConnection, liveConnectionFor } from './live-connections.js';
export { fetchRoomMessagesSince } from './missed-messages.js';
export { namespaceFromServerUrl } from './namespace.js';
export {
  editProvenReply,
  FIXED_REPLY_CONSTANT,
  provideRoomPostMask,
  type ReplySendProof,
  type ReplyTransport,
  type ReplyWire,
  sendFixedReply,
} from './outbound.js';
export { roomForProject } from './project-room.js';
export {
  type BotMembership,
  buildMessagePermalink,
  ChatPostFailed,
  fetchBotMembership,
  fetchBotRoomActivity,
  fetchBotRooms,
  fetchMessage,
  fetchMessagesBeside,
  fetchRoomHistory,
  fetchRoomMembers,
  fetchThreadMessages,
  fetchUserProfile,
  type GroupKick,
  kickFromGroup,
  ROCKETCHAT_IMAGE_CAPS,
  type RocketChatAttachment,
  type RocketChatFileRef,
  type RocketChatImageRef,
  type RocketChatRestAuth,
  type RocketChatRestMessage,
  type RocketChatRoomMember,
  reactToMessage,
  roomUploadLimit,
} from './rest-client.js';
export { resolveRoomPostAuth, roomStillBoundTo } from './room-auth.js';
export {
  type AgentProjectsGate,
  type AgentSwitchGate,
  type BriefGrantGate,
  provideAgentProjectsGate,
  provideAgentSwitchGate,
  provideBriefGrantGate,
  provideConnectionLive,
  provideDeciderReply,
  provideRoomHandlers,
  provideRoomProbe,
  provideSupportRoomHandler,
} from './room-handlers.js';
export {
  deleteRoomMessage,
  type MessageChange,
  postStagedMedia,
  type StagedMedia,
  stageRoomMedia,
} from './room-media.js';
export { buildRoutes, type Route } from './room-routing.js';
export {
  type ChatStep,
  createPrivateGroup,
  findChatAccount,
  inviteToGroup,
  postProbeLine,
  probeIdOf,
} from './room-setup.js';
export { type RoomShape, resolveRoomShape } from './room-shape.js';
export {
  dailyThread,
  keepDailyThread,
  questionThread,
  registerThread,
  releaseQuestionThread,
  utcDayOf,
} from './thread-registry.js';
export type { RocketChatBindingConfig, RocketChatConfig, RocketChatSecrets } from './types.js';
