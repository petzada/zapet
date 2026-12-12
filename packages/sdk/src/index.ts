// SDK público `zapet` (D-25): tipos gerados da OpenAPI de @zapet/contracts, com enums
// abertos (D-93.15), mais a camada à mão (idempotência, retry, auto-paginação, webhooks).
export { Zapet } from './client.js';
export { DEFAULT_BASE_URL, type RequestOptions, type ZapetOptions } from './core.js';
export {
  type WebhookVerificationReason,
  ZapetApiError,
  ZapetConnectionError,
  ZapetError,
  ZapetWebhookVerificationError,
} from './errors.js';
export type {
  Chat,
  ChatPicture,
  ChatPresenceRequest,
  ErrorCode,
  HealthResponse,
  InboxChat,
  InboxChatList,
  InboxContact,
  InboxContactList,
  InboxMessage,
  InboxMessageList,
  Instance,
  InstanceConnect,
  InstanceConnectRequest,
  InstanceCreateRequest,
  InstanceList,
  InstanceMode,
  InstanceQr,
  InstanceSettings,
  InstanceSettingsPatch,
  InstanceStatus,
  InstanceUpdateRequest,
  ListChatsQuery,
  ListContactsQuery,
  ListInstancesQuery,
  ListMessagesQuery,
  Media as MediaFile,
  MediaInput,
  MediaType,
  Message,
  MessageEdit,
  MessageEditRequest,
  MessageSendRequest,
  MessageStatus,
  MessageType,
  NumberCheck,
  NumberCheckList,
  NumberCheckRequest,
  Problem,
  WebhookEvent,
  WebhookEventSource,
  WebhookEventType,
} from './generated/openapi.js';
export {
  ErrorCodeValues,
  InstanceModeValues,
  InstanceStatusValues,
  MediaTypeValues,
  MessageStatusValues,
  MessageTypeValues,
  WebhookEventSourceValues,
  WebhookEventTypeValues,
} from './generated/openapi.js';
export type { CursorParams, Page, PagePromise } from './pagination.js';
export type {
  Chats,
  Contacts,
  Instances,
  Media,
  Messages,
  SendMessageOptions,
  UploadMediaOptions,
} from './resources.js';
export { VERSION } from './version.js';
export {
  type RawWebhook,
  type VerifyOptions,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TOLERANCE_SECONDS,
  Webhooks,
} from './webhooks.js';
