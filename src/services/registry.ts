// Typed contract surface for the service layer. Every method exposed by the
// mock APIs is declared here as an `interface`; the runtime implementations
// in `services/mocks/api.ts` declare their objects as `const x: <Name> = { ... }`
// so TypeScript enforces the shape and `Object.assign` extension becomes
// unnecessary. The export `* from` block in `services/index.ts` re-uses these
// types so the UI only ever sees typed method signatures.

import type {
  AiEditSlideInput,
  ApiEnvelope,
  AgentSettings,
  AuditLogEntry,
  BillingPlan,
  CreditBalance,
  CreditLedgerEntry,
  ExportJob,
  ExportSettings,
  GenerationJob,
  IdentityAnalysisJob,
  IdentitySource,
  IdentitySourceKind,
  Invoice,
  MarketingMetrics,
  MessageTemplate,
  NamedIdentityResponse,
  Notification,
  NotificationPreferences,
  OutlineItem,
  Payment,
  Presentation,
  PresentationCreateInput,
  PresentationPatch,
  PresentationType,
  PresentationTypeKey,
  PresentationVersion,
  PricingConfig,
  PublicPresentation,
  PurchaseTopupInput,
  Referral,
  ReferralConfig,
  Role,
  SecuritySettings,
  Session,
  ShareLink,
  Slide,
  SlidePatch,
  SourceFile,
  Subscription,
  SubscriptionTier,
  TaxSettings,
  Ticket,
  TicketCategoryConfig,
  TicketStatusConfig,
  TopupPackage,
  UpgradeInput,
  User,
  UserStatus,
  VisualDirection,
  VisualDirectionTemplate,
  VisualIdentity,
  VisualIdentityPatch,
} from "@/services/contracts/types";

/* ================================================================ */
/*                              Auth                                 */
/* ================================================================ */
export interface AuthApi {
  register(input: {
    name: string;
    email: string;
    password: string;
    referralCode?: string;
  }): Promise<ApiEnvelope<Session>>;
  login(input: { email: string; password: string }): Promise<ApiEnvelope<Session>>;
  beginGoogleOAuth(): Promise<ApiEnvelope<{ authorizationUrl: string }>>;
  completeGoogleOAuth(input: { code: string; state: string }): Promise<ApiEnvelope<Session>>;
  logout(): Promise<void>;
  me(): Promise<ApiEnvelope<Session | null>>;
  requestPasswordReset(email: string): Promise<ApiEnvelope<{ sent: true; email: string }>>;
  resendVerificationEmail(): Promise<void>;
  /**
   * Resets the password bound to the supplied token. Returns no value
   * because the OpenAPI contract is 204 No Content. The token is
   * sessionless: a user locked out can paste a fresh link in any
   * browser. Throws `TOKEN_INVALID` for unknown / consumed / expired
   * tokens and never leaks the token value in any path.
   */
  resetPassword(token: string, password: string): Promise<void>;
  /**
   * Verifies the email address bound to the supplied token. Returns no
   * value because the OpenAPI contract is 204 No Content. The token is
   * sessionless: the emailed link can be opened in any browser. Throws
   * `TOKEN_INVALID` for unknown / consumed / expired tokens.
   */
  verifyEmail(token: string): Promise<void>;
}

/* ================================================================ */
/*                          Identities                               */
/* ================================================================ */
export interface IdentityApi {
  list(): Promise<ApiEnvelope<VisualIdentity[]>>;
  get(id: string): Promise<ApiEnvelope<VisualIdentity>>;
  create(input: {
    method: IdentitySource;
    name?: string;
    url?: string;
  }): Promise<ApiEnvelope<VisualIdentity>>;
  getAnalysisJob(id: string): Promise<ApiEnvelope<IdentityAnalysisJob>>;
  analyze(
    id: string,
    sources: Array<{
      kind: "pdf" | "image" | "svg" | "url" | "text";
      url?: string;
      text?: string;
      fileName?: string;
      mimeType?: string;
    }>,
  ): Promise<ApiEnvelope<NamedIdentityResponse>>;
  applyAnswers(
    id: string,
    body: {
      answers: Array<{ role: string; hex: string }>;
      current: NamedIdentityResponse;
    },
  ): Promise<ApiEnvelope<NamedIdentityResponse>>;
  listSources(id: string): Promise<ApiEnvelope<SourceFile[]>>;
  uploadSource(
    id: string,
    input: { file: File; kind?: IdentitySourceKind; idempotencyKey: string },
  ): Promise<ApiEnvelope<SourceFile>>;
  deleteSource(id: string, fileId: string): Promise<void>;
  update(id: string, patch: VisualIdentityPatch): Promise<ApiEnvelope<VisualIdentity>>;
  setDefault(id: string): Promise<ApiEnvelope<VisualIdentity>>;
  duplicate(id: string): Promise<ApiEnvelope<VisualIdentity>>;
  archive(id: string): Promise<ApiEnvelope<{ ok: true }>>;
  remove(id: string): Promise<void>;
}
/* ================================================================ */
/*                       Credits & Balances                          */
/* ================================================================ */
/**
 * Credits surface — `balance` and `ledger` map 1:1 onto the frozen
 * `GET /credits/balance` and `GET /credits/ledger` operations, which carry
 * no `userId` and inherit authenticated current-principal security. The mock
 * derives the active full-session principal inside the mock layer and enforces
 * ownership, so there is intentionally no `userId` argument on either method.
 * `pricing` and `estimateFileAnalysis` are public read-only operations and
 * need no session.
 */
export interface CreditsApi {
  balance(): Promise<ApiEnvelope<CreditBalance>>;
  ledger(): Promise<ApiEnvelope<CreditLedgerEntry[]>>;
  pricing(): Promise<ApiEnvelope<PricingConfig>>;
  estimateFileAnalysis(pages: number): Promise<
    ApiEnvelope<{
      pages: number;
      freePages: number;
      chargeablePages: number;
      credits: number;
    }>
  >;
}

/* ================================================================ */
/*                        Presentations                              */
/* ================================================================ */
/**
 * Presentation service surface — every method maps 1:1 onto a frozen
 * `docs/openapi.yaml` operation. Ownership is derived from the active session
 * inside the mock layer; there is intentionally no `userId` argument on any
 * method that the contract documents as current-principal-scoped.
 *
 * `update` is intentionally narrow: it only accepts the fields in
 * `PresentationPatch`. Slides/outline/status/directions/shareToken/etc. live
 * behind their own dedicated endpoints so the mock cannot accidentally
 * persist forbidden fields.
 */
export interface PresentationApi {
  /* ---- Catalog (public) ---- */
  listTypes(): Promise<ApiEnvelope<PresentationType[]>>;

  /* ---- Current-principal-scoped list / CRUD ---- */
  list(): Promise<ApiEnvelope<Presentation[]>>;
  get(id: string): Promise<ApiEnvelope<Presentation>>;
  create(input: PresentationCreateInput): Promise<ApiEnvelope<Presentation>>;
  update(id: string, patch: PresentationPatch): Promise<ApiEnvelope<Presentation>>;
  duplicate(id: string): Promise<ApiEnvelope<Presentation>>;
  archive(id: string): Promise<void>;
  remove(id: string): Promise<void>;

  /* ---- Outline + directions ---- */
  generateOutline(
    id: string,
    input?: { title?: string; contentPrompt?: string },
  ): Promise<ApiEnvelope<OutlineItem[]>>;
  approveOutline(id: string, outline: OutlineItem[]): Promise<ApiEnvelope<Presentation>>;
  generateDirections(id: string): Promise<ApiEnvelope<VisualDirection[]>>;
  selectDirection(id: string, directionId: string): Promise<ApiEnvelope<Presentation>>;

  /* ---- Generation jobs ---- */
  startGeneration(id: string, idempotencyKey: string): Promise<ApiEnvelope<GenerationJob>>;
  getGenerationStatus(id: string): Promise<ApiEnvelope<GenerationJob>>;

  /* ---- Slides ---- */
  listSlides(id: string): Promise<ApiEnvelope<Slide[]>>;
  createSlide(
    id: string,
    input?: { afterIndex?: number; layout?: Slide["layout"] },
  ): Promise<ApiEnvelope<Slide>>;
  updateSlide(id: string, slideId: string, patch: SlidePatch): Promise<ApiEnvelope<Slide>>;
  deleteSlide(id: string, slideId: string): Promise<void>;
  reorderSlides(id: string, order: string[]): Promise<ApiEnvelope<Slide[]>>;
  aiEditSlide(
    id: string,
    slideId: string,
    input: AiEditSlideInput,
    idempotencyKey: string,
  ): Promise<ApiEnvelope<Slide>>;

  /* ---- Versions ---- */
  listVersions(id: string): Promise<ApiEnvelope<PresentationVersion[]>>;
  createVersion(id: string, input?: { label?: string }): Promise<ApiEnvelope<PresentationVersion>>;
  restoreVersion(id: string, versionId: string): Promise<ApiEnvelope<Presentation>>;

  /* ---- Sharing ---- */
  createShareLink(id: string): Promise<ApiEnvelope<ShareLink>>;
  revokeShareLink(token: string): Promise<void>;
  getPublicPresentation(token: string): Promise<ApiEnvelope<PublicPresentation>>;

  /* ---- Exports ---- */
  requestExport(
    id: string,
    input: { format: "pptx" | "pdf"; includeNotes?: boolean },
    idempotencyKey: string,
  ): Promise<ApiEnvelope<ExportJob>>;
  getExportJob(jobId: string): Promise<ApiEnvelope<ExportJob>>;

  /* ---- PowerPoint import (multipart; mock keeps a fileName adapter for File) ---- */
  importPowerPoint(input: {
    fileName: string;
    mode: "preserve" | "recreate";
    identityId?: string;
    idempotencyKey: string;
  }): Promise<ApiEnvelope<Presentation>>;
}

/* ================================================================ */
/*                       Versions & Editor                           */
/* ================================================================ */
/** Contract-shaped version surface for presentation-scoped snapshots. */
export interface VersionApi {
  list(presentationId: string): Promise<ApiEnvelope<PresentationVersion[]>>;
  create(
    presentationId: string,
    input?: { label?: string },
  ): Promise<ApiEnvelope<PresentationVersion>>;
  restore(presentationId: string, versionId: string): Promise<ApiEnvelope<Presentation>>;
}

/* ================================================================ */
/*                       Notifications                               */
/* ================================================================ */
export interface NotificationApi {
  list(userId: string): Promise<ApiEnvelope<Notification[]>>;
  markRead(id: string): Promise<ApiEnvelope<{ ok: true }>>;
  markAllRead(userId: string): Promise<ApiEnvelope<{ ok: true }>>;
  preferences(userId: string): Promise<ApiEnvelope<NotificationPreferences>>;
  updatePreferences(
    userId: string,
    patch: Partial<NotificationPreferences>,
  ): Promise<ApiEnvelope<NotificationPreferences>>;
}

/* ================================================================ */
/*                           Support                                 */
/* ================================================================ */
export type TicketStatusKey = TicketStatusConfig["key"];

export interface TicketApi {
  listForUser(userId: string): Promise<ApiEnvelope<Ticket[]>>;
  listAll(): Promise<ApiEnvelope<Ticket[]>>;
  get(id: string): Promise<ApiEnvelope<Ticket>>;
  create(input: {
    userId: string;
    subject: string;
    description: string;
    categoryKey: string;
    presentationId?: string;
  }): Promise<ApiEnvelope<Ticket>>;
  reply(id: string, authorId: string, message: string): Promise<ApiEnvelope<Ticket>>;
  setStatus(id: string, statusKey: TicketStatusKey): Promise<ApiEnvelope<Ticket>>;
  listStatuses(): Promise<ApiEnvelope<TicketStatusConfig[]>>;
  listCategories(): Promise<ApiEnvelope<TicketCategoryConfig[]>>;
  assign(id: string, agentId: string): Promise<ApiEnvelope<Ticket>>;
  escalate(id: string): Promise<ApiEnvelope<Ticket>>;
  addNote(id: string, authorId: string, message: string): Promise<ApiEnvelope<Ticket>>;
}

/* ================================================================ */
/*                           Billing                                 */
/* ================================================================ */
/**
 * Canonical billing surface — every method maps 1:1 onto a frozen
 * `docs/openapi.yaml` operation. Public catalog methods (`listPlans`,
 * `listTopups`) need no session; every other method derives the active
 * full-session principal inside the mock layer and enforces ownership —
 * there is intentionally no `userId` argument anywhere.
 *
 * There is deliberately no `reactivate`: the production contract only
 * supports end-of-cycle cancellation plus a fresh `upgrade`, so resuming a
 * cancelled subscription is an `upgrade` call with a new Idempotency-Key.
 */
export interface BillingApi {
  /* ---- Public catalog (no session required) ---- */
  listPlans(): Promise<ApiEnvelope<BillingPlan[]>>;
  listTopups(): Promise<ApiEnvelope<TopupPackage[]>>;

  /* ---- Current-principal billing ---- */
  getSubscription(): Promise<ApiEnvelope<Subscription>>;
  upgrade(input: UpgradeInput, idempotencyKey: string): Promise<ApiEnvelope<Subscription>>;
  cancel(): Promise<ApiEnvelope<Subscription>>;
  purchaseTopup(input: PurchaseTopupInput, idempotencyKey: string): Promise<ApiEnvelope<Payment[]>>;
  listPayments(): Promise<ApiEnvelope<Payment[]>>;
  listInvoices(): Promise<ApiEnvelope<Invoice[]>>;
  getInvoice(id: string): Promise<ApiEnvelope<Invoice>>;
}

/* ================================================================ */
/*                          Account                                  */
/* ================================================================ */
export interface DeletionSummary {
  user: User;
  scheduledAt: string | null;
  msRemaining: number;
  contents: {
    presentations: number;
    slides: number;
    identities: number;
    hasActiveSubscription: boolean;
    subscriptionTier: SubscriptionTier | null;
    pendingTickets: number;
  };
}

export interface AccountApi {
  requestDeletion(): Promise<ApiEnvelope<User>>;
  cancelDeletion(): Promise<ApiEnvelope<User>>;
  getDeletionSummary(): Promise<ApiEnvelope<DeletionSummary>>;
  /**
   * Updates the profile fields sent in the patch only (PATCH semantics per
   * the `/account/profile` contract). Email is intentionally not editable
   * through this endpoint. The subject is always the current principal —
   * there is no `userId` argument, so the caller cannot target another
   * user. The endpoint requires a `full` access session and an `active`
   * user; restricted sessions (`account_recovery`, `account_status`) and
   * non-active statuses throw `FORBIDDEN`, and a missing or invalid session
   * throws `UNAUTHORIZED`. Validates and trims `name` (1-80 chars after
   * trim); `avatarUrl` is stored as provided.
   */
  updateProfile(patch: Partial<Pick<User, "name" | "avatarUrl">>): Promise<ApiEnvelope<User>>;
}

/* ================================================================ */
/*                            Admin                                  */
/* ================================================================ */
export interface AuditQuery {
  actorRole?: Role;
  action?: string;
  from?: string;
  to?: string;
}

export interface AdminOverviewMetrics {
  totalUsers: number;
  activeSubs: number;
  freeUsers: number;
  mrrSar: number;
  presentations: number;
  slides: number;
  creditsConsumed: number;
  openTickets: number;
}
export interface AdminMetrics {
  days: Array<{ date: string; consumed: number; granted: number }>;
  statusDist: Array<{ status: Presentation["status"]; count: number }>;
  subSplit: Array<{ key: User["subscriptionTier"]; count: number }>;
  topConsumers: Array<{
    userId: User["id"];
    name: User["name"];
    tier: User["subscriptionTier"];
    credits: number;
  }>;
  newUsers7d: number;
  newPres7d: number;
}

export interface AdminUserDetail extends User {
  lastLoginAt?: string;
}

export interface AdminApi {
  overview(): Promise<ApiEnvelope<AdminOverviewMetrics>>;
  metrics(): Promise<ApiEnvelope<AdminMetrics>>;
  listUsers(): Promise<ApiEnvelope<User[]>>;
  getUser(id: string): Promise<ApiEnvelope<AdminUserDetail>>;
  updateUser(
    id: string,
    patch: Partial<Pick<User, "role" | "subscriptionTier" | "status">>,
  ): Promise<ApiEnvelope<User>>;
  setUserStatus(id: string, status: UserStatus): Promise<ApiEnvelope<User>>;
  updatePricing(patch: Partial<PricingConfig>): Promise<ApiEnvelope<PricingConfig>>;
  getPricing(): Promise<ApiEnvelope<PricingConfig>>;
  auditLog(params?: AuditQuery): Promise<ApiEnvelope<AuditLogEntry[]>>;
  grantCredits(
    userId: string,
    amount: number,
    reason?: string,
  ): Promise<ApiEnvelope<CreditLedgerEntry>>;
  listTypes(): Promise<ApiEnvelope<PresentationType[]>>;
  updateType(
    key: PresentationTypeKey,
    patch: Partial<PresentationType>,
  ): Promise<ApiEnvelope<PresentationType>>;
  createType(
    input: Omit<PresentationType, "order"> & { order?: number },
  ): Promise<ApiEnvelope<PresentationType>>;
  reorderTypes(orderedKeys: PresentationTypeKey[]): Promise<ApiEnvelope<PresentationType[]>>;
  updateTopup(id: string, patch: Partial<TopupPackage>): Promise<ApiEnvelope<TopupPackage>>;
  createTopup(
    input: Omit<TopupPackage, "id" | "order"> & { order?: number },
  ): Promise<ApiEnvelope<TopupPackage>>;
  reorderTopups(orderedIds: string[]): Promise<ApiEnvelope<TopupPackage[]>>;
  listTopups(): Promise<ApiEnvelope<TopupPackage[]>>;
  listTicketStatuses(): Promise<ApiEnvelope<TicketStatusConfig[]>>;
  listTicketCategories(): Promise<ApiEnvelope<TicketCategoryConfig[]>>;
  createTicketStatus(input: TicketStatusConfig): Promise<ApiEnvelope<TicketStatusConfig>>;
  deleteTicketStatus(key: string): Promise<ApiEnvelope<{ ok: true }>>;
  reorderTicketStatuses(orderedKeys: string[]): Promise<ApiEnvelope<TicketStatusConfig[]>>;
  createTicketCategory(input: TicketCategoryConfig): Promise<ApiEnvelope<TicketCategoryConfig>>;
  deleteTicketCategory(key: string): Promise<ApiEnvelope<{ ok: true }>>;
  reorderTicketCategories(orderedKeys: string[]): Promise<ApiEnvelope<TicketCategoryConfig[]>>;
  updateTicketStatus(
    key: string,
    patch: Partial<TicketStatusConfig>,
  ): Promise<ApiEnvelope<TicketStatusConfig>>;
  updateTicketCategory(
    key: string,
    patch: Partial<TicketCategoryConfig>,
  ): Promise<ApiEnvelope<TicketCategoryConfig>>;
  getExportSettings(): Promise<ApiEnvelope<ExportSettings>>;
  updateExportSettings(patch: Partial<ExportSettings>): Promise<ApiEnvelope<ExportSettings>>;
  getTaxSettings(): Promise<ApiEnvelope<TaxSettings>>;
  updateTaxSettings(patch: Partial<TaxSettings>): Promise<ApiEnvelope<TaxSettings>>;
  getNotificationPrefs(): Promise<ApiEnvelope<NotificationPreferences>>;
  updateNotificationPrefs(
    patch: Partial<NotificationPreferences>,
  ): Promise<ApiEnvelope<NotificationPreferences>>;
  listDirectionTemplates(): Promise<ApiEnvelope<VisualDirectionTemplate[]>>;
  saveDirectionTemplate(
    template: VisualDirectionTemplate,
  ): Promise<ApiEnvelope<VisualDirectionTemplate>>;
  createDirectionTemplate(
    input: Omit<VisualDirectionTemplate, "id" | "order"> & { order?: number },
  ): Promise<ApiEnvelope<VisualDirectionTemplate>>;
  deleteDirectionTemplate(id: string): Promise<ApiEnvelope<{ ok: true }>>;
  reorderDirectionTemplates(orderedIds: string[]): Promise<ApiEnvelope<VisualDirectionTemplate[]>>;
  listReferrals(): Promise<ApiEnvelope<Referral[]>>;
  marketingMetrics(): Promise<ApiEnvelope<MarketingMetrics>>;
  getReferralConfig(): Promise<ApiEnvelope<ReferralConfig>>;
  updateReferralConfig(patch: Partial<ReferralConfig>): Promise<ApiEnvelope<ReferralConfig>>;
  getAgentSettings(): Promise<ApiEnvelope<AgentSettings>>;
  updateAgentSettings(patch: Partial<AgentSettings>): Promise<ApiEnvelope<AgentSettings>>;
  listPayments(): Promise<ApiEnvelope<Payment[]>>;
  listInvoices(): Promise<ApiEnvelope<Invoice[]>>;
  listLedger(): Promise<ApiEnvelope<CreditLedgerEntry[]>>;
  broadcastNotification(input: {
    audience: "all" | "users" | "agents";
    category: Notification["category"];
    titleText: string;
    bodyText: string;
    href?: string;
  }): Promise<ApiEnvelope<{ count: number }>>;
  getSecuritySettings(): Promise<ApiEnvelope<SecuritySettings>>;
  updateSecuritySettings(patch: Partial<SecuritySettings>): Promise<ApiEnvelope<SecuritySettings>>;
  listMessageTemplates(): Promise<ApiEnvelope<MessageTemplate[]>>;
  saveMessageTemplate(input: MessageTemplate): Promise<ApiEnvelope<MessageTemplate>>;
  deleteMessageTemplate(key: string): Promise<ApiEnvelope<{ ok: true }>>;
}

/* ================================================================ */
/*                        Route Guards                               */
/* ================================================================ */
export type GuardOutcome =
  | { ok: true; session: Session }
  | { ok: false; redirect: "/auth/login" | "/app" | "/agent/tickets" | "/admin" };

export interface SessionGuardOptions {
  /** Allowed roles. When omitted, every authenticated user is allowed. */
  roles?: readonly Role[];
  /** Account statuses that pass the guard. Defaults to `["active"]`. */
  allowStatuses?: readonly UserStatus[];
}
