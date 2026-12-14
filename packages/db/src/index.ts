// Ponto de entrada para os Workers. Nada aqui importa `node:fs`.

export type {
  AccountSummary,
  ProvisionInput,
  ProvisionResult,
  TermsContext,
} from './accounts.js';
export {
  DEFAULT_PROJECT_NAME,
  loadAccount,
  provisionAccount,
  recordTermsAcceptance,
} from './accounts.js';
export type { AgentPlanSync } from './agents.js';
export { syncAgentsWithPlan } from './agents.js';
export type { LatencyStats, TenantLatencyReport } from './bench.js';
export { measureTenantLatency } from './bench.js';
export type {
  Db,
  DbEnv,
  DbOptions,
  ExpiredMedia,
  InboxMaintenanceResult,
  ResolvedApiKey,
  ResolvedAuthUser,
  ResolvedConnectLink,
  ResolvedProviderInstance,
  RoleReport,
  Row,
  SignupConsentInput,
  TenantTx,
  TxTiming,
  WaitlistJoinInput,
  WaitlistJoinResult,
  WebhookMaintenanceResult,
} from './client.js';
export {
  connectionStringFromEnv,
  createDb,
  createDbFromEnv,
  isRoleSafe,
  isUuid,
  openSql,
} from './client.js';
export type { BetaInviteStatus, InviteSql, IssuedBetaInvite } from './invites.js';
export {
  acceptBetaInvite,
  BETA_INVITE_TTL_SECONDS,
  checkBetaInvite,
  generateInviteToken,
  hasAcceptedBetaInvite,
  hashInviteToken,
  hasOpenBetaInvite,
  issueBetaInvite,
} from './invites.js';
export type { Migration, MigrationResult } from './migrate.js';
export { runMigrations } from './migrate.js';
export type {
  ChangePlanInput,
  ChangePlanResult,
  ConfirmExtraResult,
  CreateSubscriptionInput,
  ExtraPurchase,
  ExtraPurchaseStatus,
  PlanSnapshot,
  RequestExtraInput,
  RequestExtraResult,
} from './plans.js';
export {
  cancelExtraPurchase,
  changePlan,
  checkNewInstance,
  confirmExtraPurchase,
  createSubscription,
  loadPlan,
  lockPlan,
  requestExtraPurchase,
  setExtrasLimit,
  setRetentionDays,
} from './plans.js';
