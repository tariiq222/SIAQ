// Domain type definitions — shared between the mock layer and any future real
// REST API. Field names, enums, and error codes stay in English; every string
// shown to the user comes from the i18n layer.

export type UUID = string;
export type ISODate = string;

/* ================================================================ */
/*                         Auth & Users                              */
/* ================================================================ */
export type Role = "user" | "agent" | "admin";
export type UserStatus = "active" | "suspended" | "pending_deletion" | "deleted";
export type SubscriptionTier = "free" | "paid";
export type SubscriptionStatus =
  | "free"
  | "active"
  | "past_due"
  | "cancelled_at_period_end"
  | "expired"
  | "suspended";

export interface User {
  id: UUID;
  email: string;
  name: string;
  role: Role;
  createdAt: ISODate;
  emailVerified: boolean;
  status: UserStatus;
  deletionScheduledAt?: ISODate;
  subscriptionTier: SubscriptionTier;
  googleConnected: boolean;
  avatarUrl?: string;
  /** Unique shareable code used by the referral program. */
  referralCode: string;
  /** Id of the user whose referral code created this account, if any. */
  referredBy?: UUID;
}

/**
 * Public session shape returned by login/register/me and frozen in
 * docs/openapi.yaml. The opaque server-side session id (held in an
 * HttpOnly cookie in production) is intentionally NOT part of the public
 * DTO; only the session-bound CSRF token is exposed to the client so it
 * can echo it back on authenticated unsafe methods.
 */
export interface Session {
  user: User;
  expiresAt: ISODate;
  csrfToken: string;
}

/* ================================================================ */
/*                       Visual Identities                           */
/* ================================================================ */
export type IdentityStatus =
  | "draft"
  | "uploading"
  | "analyzing"
  | "review_required"
  | "ready"
  | "failed"
  | "archived";

export type IdentitySource = "pdf" | "logo_manual" | "url" | "combined";

export type IdentitySourceKind = "logo" | "brand_guide" | "other";

export interface IdentityAnalysisJob {
  identityId: UUID;
  status: "queued" | "running" | "succeeded" | "failed";
  progress: number;
  message?: string;
  updatedAt?: ISODate;
}

export type TokenOrigin = "extracted" | "inferred" | "asked" | "manual" | "default";

export interface ColorToken {
  hex: string;
  cmyk?: [number, number, number, number];
  origin: TokenOrigin;
  confidence: number;
  evidence?: string;
}

export interface IdentityAsset {
  id: UUID;
  identityId: UUID;
  kind: "logo" | "background" | "styleRef" | "icon" | "pattern" | "font";
  url: string;
  meta?: Record<string, unknown>;
  order?: number;
}

export interface SurfaceProfile {
  key: string;
  label: string;
  page: { widthMm: number; heightMm: number };
  margins: { top: number; right: number; bottom: number; left: number };
  bleedMm: number;
  columns: number;
  gutterMm: number;
  baseSizePt: number;
  minSizePt: number;
  colorSpace: "rgb" | "cmyk";
  active: boolean;
  order: number;
}

export interface NamedIdentityResponse {
  colors: Record<IdentityColorRole, ColorToken>;
  typography: IdentityTypography;
  pendingQuestions: Array<{
    role: IdentityColorRole;
    question: string;
    options: ColorToken[];
  }>;
  decisions: Array<{ role: IdentityColorRole; token: ColorToken; reason: string }>;
  overallConfidence: number;
}
export interface VisualIdentity {
  id: UUID;
  userId: UUID;
  name: string;
  status: IdentityStatus;
  isDefault: boolean;
  createdAt: ISODate;
  updatedAt: ISODate;
  sourceMethod: IdentitySource;
  primaryLogoUrl?: string;
  altLogoUrl?: string;
  symbolUrl?: string;
  description?: string;
  tone?: string;
  rules?: {
    mustFollow: string[];
    mustAvoid: string[];
  };
  primaryColors: string[];
  secondaryColors: string[];
  backgroundColors: string[];
  arabicFont: string;
  englishFont: string;
  headingFont: string;
  bodyFont: string;
  imageStyle: string;
  illustrationStyle: string;
  iconStyle: string;
  shapes: string;
  logoNotes: string;
  assets?: IdentityAsset[];
  tokens?: IdentityTokens;
}

/**
 * Fields callers may change on an identity. Server-owned identity, ownership,
 * and timestamp fields are intentionally absent from the public patch shape.
 */
export type VisualIdentityPatch = Partial<
  Omit<VisualIdentity, "id" | "userId" | "createdAt" | "updatedAt" | "isDefault">
>;

/**
 * The 10 semantic color roles a slide template asks for by name. The mapping from
 * each role to a concrete hex value lives in `IdentityTokens.colors` and is
 * what the editor lets the user reassign per role.
 */
export type IdentityColorRole =
  | "brand" // primary brand color (logos, headings on light bg, CTAs)
  | "accent" // the brand's "pop" color used sparingly for emphasis
  | "surface" // default slide background (often white or near-white)
  | "surfaceAlt" // secondary background (cards, sidebars, alternating rows)
  | "text" // primary readable text color
  | "textMuted" // secondary/caption text
  | "border" // dividers, table rules, card edges
  | "success" // positive states (chart up, badge, success toast)
  | "warning" // caution states and threshold highlights
  | "danger"; // negative states and destructive highlights

export const IDENTITY_COLOR_ROLES: ReadonlyArray<IdentityColorRole> = [
  "brand",
  "accent",
  "surface",
  "surfaceAlt",
  "text",
  "textMuted",
  "border",
  "success",
  "warning",
  "danger",
];

/** A flat palette of role → hex. Undefined roles fall back to safe defaults. */
export type IdentityColorRoles = Partial<Record<IdentityColorRole, string>>;

/**
 * Font stack + weight ladder for the identity. Keeps Arabic and English on
 * separate stacks so RTL slides get the right glyph coverage without the LTR
 * font substituting Arabic.
 */
export interface IdentityTypography {
  /** Arabic stack applied to all RTL runs and to the document-level dir=rtl. */
  arabicStack: string;
  /** Latin stack applied to LTR runs inside otherwise-RTL slides. */
  englishStack: string;
  /** Which stack to use for headings (H1/H2/H3). */
  headingStack: "arabic" | "english";
  /** Which stack to use for body. */
  bodyStack: "arabic" | "english";
  /** Optional role-specific family when headings differ from the language stack. */
  headingFamily?: string;
  /** Optional role-specific family when body copy differs from the language stack. */
  bodyFamily?: string;
  /** CQW-based size scale. Keys map to typographic roles; values are
   *  percentage of slide width so they survive 16:9 resizes. */
  sizeScale: {
    h1: number;
    h2: number;
    h3: number;
    body: number;
    caption: number;
  };
  /** Multiplier for `line-height` over `font-size`. */
  lineHeight: number;
  /** Recommended font weight (400 / 500 / 600 / 700) for headings. */
  headingWeight: 400 | 500 | 600 | 700;
  bodyWeight: 400 | 500 | 600 | 700;
}

/**
 * Spacing & shape tokens in cqw (percent of slide width) so a 1920×1080 and a
 * 1280×720 slide keep the same visual rhythm.
 */
export interface IdentitySpacing {
  /** Safe-area inset inside the slide frame, all four sides in cqw. */
  safeInset: number;
  /** Gap between two block elements, in cqw. */
  blockGap: number;
  /** Default border radius in cqw. 1.2 ≈ 12px at 960px reference width. */
  radius: number;
  /** Border thickness in cqw. 0.1 ≈ 1px. */
  hairline: number;
}

export interface IdentityTokens {
  colors: IdentityColorRoles;
  typography: IdentityTypography;
  spacing: IdentitySpacing;
  /** Ordered categorical colors used by charts and report data visualizations. */
  dataViz?: string[];
}

/* ================================================================ */
/*                       Presentation Types                          */
/* ================================================================ */
export type PresentationTypeKey = "project" | "sales" | "pitch" | "exec" | "training" | "strategy";

export interface PresentationType {
  key: PresentationTypeKey;
  nameKey: string;
  descriptionKey: string;
  icon: string;
  suggestedSlides: number;
  toneKey: string;
  active: boolean;
  order: number;
  /** Per-type generation agent override; falls back to AgentSettings. */
  agentModel?: string;
  /** Per-type prompt overrides per flow step; empty steps inherit the global defaults. */
  agentPrompts?: AgentPrompts;
}

/* ================================================================ */
/*                        Presentations                              */
/* ================================================================ */
export type PresentationStatus =
  | "draft"
  | "awaiting_identity"
  | "analyzing_sources"
  | "outline_generating"
  | "outline_ready"
  | "awaiting_approval"
  | "directions_generating"
  | "awaiting_direction"
  | "awaiting_credit"
  | "generating"
  | "partial"
  | "ready"
  | "failed"
  | "archived";

export type SlideStatus = "queued" | "generating" | "done" | "failed";

export interface OutlineItem {
  id: UUID;
  order: number;
  title: string;
  purpose: string;
  sourceRefs?: string[];
}

export interface Slide {
  id: UUID;
  order: number;
  title: string;
  status: SlideStatus;
  layout: "cover" | "content" | "two-col" | "quote" | "stats" | "closing";
  body: string;
  bullets: string[];
  imageUrl?: string;
  accentColor?: string;
  backgroundId?: UUID;
  notes?: string;
  elements?: SlideElement[];
}

export type ElementKind = "title" | "text" | "bullets" | "image" | "shape";

export interface ElementStyle {
  role?: IdentityColorRole;
  sizeRole?: "h1" | "h2" | "h3" | "body" | "caption";
  fontRole?: "heading" | "body";
  colorOverride?: string;
  sizeAdjust?: number;
  fontSize?: number; // cqw — % of slide width; 3.4 ≈ 33px at 960px reference width
  color?: string;
  background?: string;
  align?: "start" | "center" | "end";
  fontWeight?: "normal" | "bold";
  fontFamily?: string;
  radius?: number;
  hidden?: boolean;
  variant?: "list" | "stats"; // bullets rendering
}

export interface SlideElement {
  id: UUID;
  kind: ElementKind;
  x: number; // % of slide width (physical left origin)
  y: number; // % of slide height (top origin)
  w: number; // %
  h: number; // %
  z: number;
  style?: ElementStyle;
  text?: string; // title/text
  items?: string[]; // bullets
  imageUrl?: string; // image
}

export interface PresentationTheme {
  primaryColor?: string;
  background?: string;
  headingFont?: string;
  bodyFont?: string;
}

/**
 * Frozen `PresentationCreateInput` shape from docs/openapi.yaml. Only these
 * fields are accepted by the create endpoint; ownership is derived from the
 * session, never from a client-supplied `userId`.
 */
export interface PresentationCreateInput {
  identityId?: UUID;
  typeKey?: PresentationTypeKey;
  title?: string;
  contentPrompt?: string;
}

/**
 * Frozen `PresentationPatch` shape. Server-managed fields (id, userId, status,
 * createdAt, updatedAt, sources, outline, directions, selectedDirectionId,
 * slides, shareToken, archivedAt) are intentionally absent — they are
 * modified through dedicated endpoints (slide CRUD, outline approval,
 * direction selection, generation jobs, share/export jobs, archive/restore).
 */
export type PresentationPatch = {
  identityId?: UUID;
  typeKey?: PresentationTypeKey;
  title?: string;
  contentPrompt?: string;
  theme?: PresentationTheme;
};

/**
 * Fields that may appear on a slide body. Frozen by `updateSlide` /
 * `createSlide`. The editor's `applyLegacyPatch` already maps the legacy
 * `Slide` surface to these; we expose them as the safe editable surface so
 * `updateSlide` callers cannot reach server-managed fields like `id`,
 * `order`, or `status`.
 */
export interface SlidePatch {
  title?: string;
  body?: string;
  bullets?: string[];
  layout?: Slide["layout"];
  imageUrl?: string;
  accentColor?: string;
  notes?: string;
  elements?: SlideElement[];
}

/** Body of `POST /presentations/{id}/slides/{slideId}/ai-edit`. */
export interface AiEditSlideInput {
  instruction: string;
  scope?: "text" | "layout" | "both";
}

/** Public read-only projection returned by `getPublicPresentation`. */
export interface PublicPresentation {
  id: UUID;
  title: string;
  typeKey: PresentationTypeKey;
  slides: Slide[];
  identity?: {
    headingFont?: string;
    bodyFont?: string;
    palette?: string[];
  };
}

/** `ShareLink` from the contract — `{ token, url, createdAt }`. */
export interface ShareLink {
  token: string;
  url: string;
  createdAt: ISODate;
}

/** `GenerationJob` poll response. */
export interface GenerationJob {
  presentationId: UUID;
  status: "queued" | "running" | "succeeded" | "failed";
  progress: number;
  remainingSlides?: number;
  message?: string;
  updatedAt?: ISODate;
}

/** `ExportJob` 202 response and `getExportJob` poll response. */
export interface ExportJob {
  id: UUID;
  presentationId: UUID;
  format: "pptx" | "pdf";
  status: "queued" | "running" | "succeeded" | "failed";
  downloadUrl?: string;
  errorMessage?: string;
  createdAt: ISODate;
  completedAt?: ISODate;
}

/** Version snapshot — same shape as the contract's `PresentationVersion.snapshot`. */
export interface PresentationVersionSnapshot {
  title: string;
  slides: Slide[];
  selectedDirectionId?: UUID;
}
export interface VisualDirection {
  id: UUID;
  labelKey: string;
  descriptionKey: string;
  palette: string[];
  headingFont: string;
  bodyFont: string;
  imageStyle: string;
  layoutStyle: string;
  coverThumbUrl?: string;
}

export interface VisualDirectionTemplate {
  id: UUID;
  labelKey: string;
  descriptionKey: string;
  palette: string[];
  headingFont: string;
  bodyFont: string;
  imageStyle: string;
  layoutStyle: string;
  order: number;
  active: boolean;
}

export interface SourceFile {
  id: UUID;
  name: string;
  mime: string;
  size: number;
  pages: number;
  status: "uploaded" | "analyzing" | "analyzed" | "failed";
  createdAt: ISODate;
}

export interface Presentation {
  id: UUID;
  userId: UUID;
  identityId?: UUID;
  typeKey?: PresentationTypeKey;
  title: string;
  status: PresentationStatus;
  createdAt: ISODate;
  updatedAt: ISODate;
  contentPrompt?: string;
  sources: SourceFile[];
  outline?: OutlineItem[];
  directions?: VisualDirection[];
  selectedDirectionId?: UUID;
  slides: Slide[];
  shareToken?: string;
  archivedAt?: ISODate;
  theme?: PresentationTheme;
}

export interface PresentationVersion {
  id: UUID;
  presentationId: UUID;
  createdAt: ISODate;
  source: "manual" | "ai" | "regenerate" | "restore";
  label: string;
  snapshot: {
    title: string;
    slides: Slide[];
    selectedDirectionId?: UUID;
  };
}

/* ================================================================ */
/*                        Credits & Pricing                          */
/* ================================================================ */
export type CreditSource = "free_daily" | "monthly" | "topup" | "referral";

export interface CreditBalance {
  free: { available: number; capDaily: number; resetsAt: ISODate };
  monthly: { available: number; total: number; expiresAt?: ISODate; periodStartsAt?: ISODate };
  /**
   * Additional spendable buckets — purchased top-ups, admin grants, and
   * referral rewards. `expiresAt` is absent for non-expiring grants.
   */
  topups: Array<{ id: UUID; available: number; total: number; expiresAt?: ISODate }>;
}

export type CreditReason =
  | "slide_generation"
  | "slide_regeneration"
  | "slide_redesign"
  | "ai_text_edit"
  | "image_generation"
  | "image_edit"
  | "file_analysis"
  | "export_pptx"
  | "export_pdf"
  | "share_link"
  | "admin_adjustment"
  | "refund"
  | "referral_signup"
  | "referral_subscription";

export interface CreditLedgerEntry {
  id: UUID;
  userId: UUID;
  createdAt: ISODate;
  reason: CreditReason;
  amount: number; // negative = deduction, positive = grant/refund
  source?: CreditSource;
  presentationId?: UUID;
  slideId?: UUID;
  balanceBefore: number;
  balanceAfter: number;
  status: "estimated" | "reserved" | "consumed" | "refunded" | "failed" | "expired";
  note?: string;
  expiresAt?: ISODate;
}

export interface PricingConfig {
  costPerSlide: number;
  freeDailySlides: number;
  freeAnalysisPages: number;
  costPerPageBlock: number;
  pageBlockSize: number;
  aiTextEdit: number;
  slideRedesign: number;
  imageGeneration: number;
  imageEdit: number;
  exportPptx: number;
  exportPdf: number;
  shareLink: number;
  reservationPolicy: "reserve_then_charge" | "charge_after_success";
  subscriptionPriceSar: number;
  subscriptionMonthlyCredits: number;
  cancellationPolicy: "period_end" | "immediate";
  refundWindowDays: number;
}

export interface Subscription {
  id: UUID;
  userId: UUID;
  status: SubscriptionStatus;
  priceSar: number;
  monthlyCredits: number;
  currentPeriodStart?: ISODate;
  currentPeriodEnd?: ISODate;
  cancelAt?: ISODate;
}

export interface TopupPackage {
  id: UUID;
  nameKey: string;
  credits: number;
  priceSar: number;
  expiryMonths: number;
  active: boolean;
  order: number;
}

/* ================================================================ */
/*                           Billing                                 */
/* ================================================================ */
/** Canonical plan keys per `docs/openapi.yaml` (`BillingPlanKey`). */
export type BillingPlanKey = "monthly" | "yearly";
export type BillingPlanInterval = "month" | "year";

/**
 * Contract-equivalent `BillingPlan` (mirrors the generated read-only model).
 * The mock catalog intentionally lists only the monthly plan, priced from the
 * admin PricingConfig; no annual price is invented.
 */
export interface BillingPlan {
  key: BillingPlanKey;
  interval: BillingPlanInterval;
  priceSar: number;
  monthlyCredits: number;
  /** Stable capability keys (not user-facing copy). */
  features: string[];
  active: boolean;
}

/** `POST /billing/subscription` request body. */
export interface UpgradeInput {
  planKey: BillingPlanKey;
  paymentMethodId?: string;
}

/** `POST /billing/topups` request body. */
export interface PurchaseTopupInput {
  packageId: UUID;
  paymentMethodId?: string;
}

export type PaymentStatus = "pending" | "paid" | "failed" | "refunded" | "cancelled";
export type PaymentMethod = "mada" | "applepay" | "card";

export interface Payment {
  id: UUID;
  userId: UUID;
  createdAt: ISODate;
  /** Net amount before tax. Gross paid total is `amountSar + taxSar`. */
  amountSar: number;
  /** Tax component of the payment. Gross paid total is `amountSar + taxSar`. */
  taxSar: number;
  method: PaymentMethod;
  status: PaymentStatus;
  kind: "subscription" | "topup";
  reference: string;
  invoiceId?: UUID;
}

export interface Invoice {
  id: UUID;
  userId: UUID;
  paymentId: UUID;
  number: string;
  issuedAt: ISODate;
  /** Net amount before tax. */
  amountSar: number;
  /** Tax component; totalSar = amountSar + taxSar. */
  taxSar: number;
  /** Gross total the customer pays. */
  totalSar: number;
  lineItems: Array<{ description: string; amountSar: number }>;
}

/* ================================================================ */
/*                        Notifications                              */
/* ================================================================ */
export type NotificationCategory =
  | "subscription_expiring"
  | "monthly_credits_expiring"
  | "topup_expiring"
  | "generation_ready"
  | "ticket_reply"
  | "system";

export interface Notification {
  id: UUID;
  userId: UUID;
  createdAt: ISODate;
  category: NotificationCategory;
  titleKey: string;
  bodyKey: string;
  bodyArgs?: Record<string, string | number>;
  /** Free-text override shown instead of `titleKey` (admin broadcasts). */
  titleText?: string;
  /** Free-text override shown instead of `bodyKey` (admin broadcasts). */
  bodyText?: string;
  readAt?: ISODate;
  href?: string;
}

export interface NotificationPreferences {
  inApp: boolean;
  email: boolean;
  subscriptionLeadDays: number;
  monthlyLeadDays: number;
  topupLeadDays: number;
}

/* ================================================================ */
/*                        Support Tickets                            */
/* ================================================================ */
export interface TicketStatusConfig {
  key: string;
  labelKey: string;
  color: string;
  order: number;
  isFinal: boolean;
}

export interface TicketCategoryConfig {
  key: string;
  labelKey: string;
  order: number;
}

export interface Ticket {
  id: UUID;
  userId: UUID;
  subject: string;
  description: string;
  categoryKey: string;
  statusKey: string;
  priority: "low" | "normal" | "high" | "urgent";
  assignedAgentId?: UUID;
  presentationId?: UUID;
  paymentId?: UUID;
  createdAt: ISODate;
  updatedAt: ISODate;
  replies: TicketReply[];
  internalNotes: TicketNote[];
  attachments: Array<{ id: UUID; name: string; size: number }>;
  escalated: boolean;
}

export interface TicketReply {
  id: UUID;
  authorId: UUID;
  authorRole: Role;
  createdAt: ISODate;
  message: string;
}

export interface TicketNote {
  id: UUID;
  authorId: UUID;
  createdAt: ISODate;
  message: string;
}

/* ================================================================ */
/*                          Admin                                    */
/* ================================================================ */
export interface AuditLogEntry {
  id: UUID;
  actorId: UUID;
  actorRole: Role;
  action: string;
  entityType: string;
  entityId: UUID;
  createdAt: ISODate;
  ipAddress: string;
  requestId: string;
  before?: unknown;
  after?: unknown;
}

export interface ExportSettings {
  pptxEnabled: boolean;
  pdfEnabled: boolean;
  shareEnabled: boolean;
}

export interface TaxSettings {
  mode: "inclusive" | "exclusive" | "separate";
  ratePct: number;
}

/* ================================================================ */
/*                          Referrals                                */
/* ================================================================ */
export type ReferralStatus = "pending" | "fulfilled";

export interface Referral {
  id: UUID;
  referrerId: UUID;
  inviteeId: UUID;
  /** The referral code that was used at registration. */
  code: string;
  status: ReferralStatus;
  /** True once the invitee signup reward has been granted. */
  signupRewardPaid: boolean;
  /** True once the invitee subscription reward has been granted. */
  subscriptionRewardPaid: boolean;
  /** Set when the invitee upgrades to a paid subscription. */
  inviteeSubscribedAt?: ISODate;
  createdAt: ISODate;
}

export interface ReferralConfig {
  /** Master switch — when off, no rewards are dispensed for new events. */
  enabled: boolean;
  /** Credits granted to the invitee when they register with a code. */
  inviteeSignupCredits: number;
  /** Credits granted to the referrer when the invitee subscribes. */
  referrerSubscriptionCredits: number;
  /** Credits granted to the invitee when they subscribe. */
  inviteeSubscriptionCredits: number;
}

export interface ReferrerStat {
  userId: UUID;
  name: string;
  invites: number;
  converted: number;
  rewardsCredits: number;
}

export interface MarketingMetrics {
  totalReferrals: number;
  convertedReferrals: number;
  /** Percentage of invitees who subscribed (0-100). */
  conversionRatePct: number;
  /** Total credits dispensed as referral rewards (signup + subscription). */
  rewardsPaidCredits: number;
  topReferrers: ReferrerStat[];
}

/* ================================================================ */
/*                    Generation Agents (config)                     */
/* ================================================================ */
export type GenerationStep = "outline" | "direction" | "generate" | "refine";

/** Prompt templates for the fixed slide-creation flow steps. */
export interface AgentPrompts {
  outline?: string;
  direction?: string;
  generate?: string;
  refine?: string;
}

/** Platform-wide agent defaults inherited by every presentation type. */
export interface AgentSettings {
  defaultModel: string;
  prompts: AgentPrompts;
}

/* ================================================================ */
/*                    Security & Message Templates                   */
/* ================================================================ */
export interface SecuritySettings {
  sessionTimeoutMinutes: number;
  maxLoginAttempts: number;
  signupEnabled: boolean;
  emailVerificationRequired: boolean;
}

export interface MessageTemplate {
  key: string;
  subject: string;
  body: string;
  active: boolean;
}

/* ================================================================ */
/*                          Envelopes                                */
/* ================================================================ */
export interface ApiEnvelope<T> {
  data: T;
  meta?: Record<string, unknown>;
  request_id: string;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    field_errors?: Record<string, string>;
  };
  request_id: string;
}
