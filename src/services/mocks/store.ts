// Persistent in-browser mock database. Everything the UI reads/writes
// hits this store. Data is JSON-serialized to localStorage under one key so
// a page reload keeps demo state and testers see continuity.

import type {
  AuditLogEntry,
  CreditLedgerEntry,
  ExportJob,
  ExportSettings,
  GenerationJob,
  IdentityAnalysisJob,
  Invoice,
  Notification,
  NotificationPreferences,
  Payment,
  Presentation,
  PresentationType,
  PresentationVersion,
  PricingConfig,
  AgentSettings,
  MessageTemplate,
  Referral,
  ReferralConfig,
  SecuritySettings,
  ShareLink,
  Subscription,
  TaxSettings,
  Ticket,
  TicketCategoryConfig,
  TicketStatusConfig,
  TopupPackage,
  User,
  VisualIdentity,
  VisualDirectionTemplate,
  SourceFile,
} from "@/services/contracts/types";
import type { StoredSession, TokenStore } from "@/services/contracts/auth";
// SIAQ-local additive re-export: the captured credits-contract.test.ts
// imports this type from the store module directly (it imports from
// "@/services/contracts/auth" in the current upstream source).
export type { StoredSession } from "@/services/contracts/auth";
import * as seed from "./seed";
import { LocalStorageTokenStore } from "./local-storage-token-store";

const KEY = "siyaq.mock.v4";

/** Canonical notification preferences used when neither the per-user record
    nor the admin-default record exists. Matches the documented default in
    docs/openapi.yaml and is the fallback registered accounts are cloned
    from until an admin saves their own defaults. */
export const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  inApp: true,
  email: true,
  subscriptionLeadDays: 7,
  monthlyLeadDays: 3,
  topupLeadDays: 14,
};

export class StorageQuotaError extends Error {
  constructor(message = "تجاوزت سعة تخزين المتصفح") {
    super(message);
    this.name = "StorageQuotaError";
  }
}

export interface DevOutboxRecord {
  id: string;
  to: string;
  kind: "email_verification" | "password_reset";
  href: string;
  createdAt: string;
  expiresAt: string;
}

export interface GoogleOAuthTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  expectedCode: string;
  expiresAt: string;
  userId: string;
}

/** Billing idempotency record for a completed billing operation, keyed by
 *  the operation-scoped Idempotency-Key. Discriminated so upgrade replays
 *  can return the original response even after the live subscription later
 *  changes (cancel/renew): upgrade records freeze an immutable clone of the
 *  Subscription response plus its resource id, while topup records keep only
 *  the payment resource id — payments are immutable, so the id alone stays
 *  sufficient. Plain JSON, safe to persist to localStorage. */
export type BillingIdempotencyRecord =
  | { kind: "upgrade"; resourceId: string; snapshot: Subscription }
  | { kind: "topup"; resourceId: string };

export interface DB {
  users: User[];
  /** id → password for locally registered accounts. Seeded users have no
      entry and fall back to DEMO_PASSWORD at login. */
  passwords: Record<string, string>;
  /** normalized email → consecutive failed login attempts. Plain-data
      counter so throttling survives reloads and resets with the DB. */
  loginAttempts: Record<string, number>;
  /** userId → one-time email-verification record. Each record carries
   *  the opaque token that gets emailed plus an absolute ISO expiry.
   *  Minted by mock register when the verification policy is required,
   *  consumed by verifyEmail on success, and kept independent from
   *  both the opaque session id and the session CSRF token. Persisted
   *  in the DB so the emailed-link flow is replayable across reloads. */
  emailVerificationTokens: Record<string, { token: string; expiresAt: string }>;
  /** token → password-reset record. `userId` binds the token to a
   *  specific account, `email` is the address the request was made for
   *  (kept for re-mint/rotate on a follow-up request), and `expiresAt`
   *  is an ISO timestamp after which the token is rejected with
   *  TOKEN_INVALID. Persisted in the DB so the emailed-link flow
   *  survives a reload. */
  passwordResetTokens: Record<string, { userId: string; email: string; expiresAt: string }>;
  /** Persisted development-only email messages. Raw links are retained only
   *  here and in their corresponding one-time token tables. */
  devOutbox: DevOutboxRecord[];
  /** Short-lived server-side Google authorization transactions. */
  googleOAuthTransactions: Record<string, GoogleOAuthTransaction>;
  identities: VisualIdentity[];
  /** Identity-owned source metadata; file bytes are intentionally not persisted. */
  identitySources: Record<string, SourceFile[]>;
  /** Identity analysis state keyed by the owned identity id. */
  identityAnalysisJobs: Record<string, IdentityAnalysisJob>;
  /** Scoped Idempotency-Key → source id mappings for identity uploads. */
  identitySourceIdempotency: Record<string, Record<string, string>>;
  presentations: Presentation[];
  versions: PresentationVersion[];
  /**
   * Active share-link metadata keyed by token. The presentation-level
   * `shareToken` field is the canonical pointer; this table lets the mock
   * track creation time, token ownership, and revocation status so
   * `getPublicPresentation` can throw `NOT_FOUND` for unknown / revoked
   * tokens and the editor can show the full `ShareLink` URL.
   */
  shareLinks: ShareLink[];
  /** Set of revoked share tokens; queries for these return `NOT_FOUND`. */
  revokedShareTokens: string[];
  /** Generation jobs keyed by presentation id. */
  generationJobs: Record<string, GenerationJob>;
  /** Operation-scoped idempotency key to resource id mappings. */
  presentationIdempotency: Record<string, string>;
  /** Billing idempotency state: operation-scoped key → record (see
   *  `BillingIdempotencyRecord`). Upgrade records replay an immutable
   *  Subscription snapshot; topup records replay by payment resource id.
   *  Persisted databases written by older mock versions may still hold a
   *  bare resource-id string under a key; the billing replay paths tolerate
   *  those legacy values and migrate them to a record on first replay. */
  billingIdempotency: Record<string, BillingIdempotencyRecord | string>;
  /** Export jobs keyed by job id. The contract uses 202 + poll. */
  exportJobs: ExportJob[];
  presentationTypes: PresentationType[];
  pricing: PricingConfig;
  topups: TopupPackage[];
  subscriptions: Subscription[];
  ledger: CreditLedgerEntry[];
  payments: Payment[];
  invoices: Invoice[];
  notifications: Notification[];
  notificationPrefs: Record<string, NotificationPreferences>;
  tickets: Ticket[];
  ticketStatuses: TicketStatusConfig[];
  ticketCategories: TicketCategoryConfig[];
  audit: AuditLogEntry[];
  exportSettings: ExportSettings;
  tax: TaxSettings;
  directionTemplates: VisualDirectionTemplate[];
  referrals: Referral[];
  referralConfig: ReferralConfig;
  agentSettings: AgentSettings;
  securitySettings: SecuritySettings;
  messageTemplates: MessageTemplate[];
}

function makeDefault(): DB {
  // Deep-clone the canonical seed state on every reset. The mock APIs mutate
  // DB records in place (users, notification prefs, ledger entries, …), so a
  // shallow copy of the fixture arrays would keep sharing object identity
  // with the module-level seed constants — one write would permanently
  // overwrite the canonical values and resetDB() could never restore them
  // (demo resets, test isolation, and seeded demo accounts would all leak
  // earlier edits). Seed fixtures are plain JSON (ISO date strings, no
  // functions or class instances), which makes structuredClone a single safe
  // boundary; unlike JSON round-tripping it also preserves undefined-valued
  // optional fields.
  return structuredClone({
    users: seed.seedUsers,
    passwords: {},
    loginAttempts: {},
    emailVerificationTokens: {},
    passwordResetTokens: {},
    devOutbox: [],
    googleOAuthTransactions: {},
    identities: seed.seedIdentities,
    identitySources: {},
    identityAnalysisJobs: {},
    identitySourceIdempotency: {},
    presentations: seed.initialPresentations,

    versions: seed.initialVersions,
    shareLinks: seed.initialShareLinks,
    revokedShareTokens: [],
    generationJobs: seed.initialGenerationJobs,
    presentationIdempotency: {},
    billingIdempotency: {},
    exportJobs: [],
    presentationTypes: seed.seedPresentationTypes,
    pricing: seed.seedPricing,
    topups: seed.seedTopups,
    subscriptions: seed.seedSubscriptions,
    ledger: seed.initialLedger,
    payments: seed.initialPayments,
    invoices: seed.initialInvoices,
    notifications: seed.seedNotifications,
    notificationPrefs: seed.seedNotificationPrefs,
    tickets: seed.initialTickets,
    ticketStatuses: seed.seedTicketStatuses,
    ticketCategories: seed.seedTicketCategories,
    audit: seed.initialAudit,
    directionTemplates: seed.seedDirectionTemplates,
    exportSettings: seed.seedExportSettings,
    tax: seed.seedTax,
    referrals: seed.seedReferrals,
    referralConfig: seed.seedReferralConfig,
    agentSettings: seed.seedAgentSettings,
    securitySettings: seed.seedSecuritySettings,
    messageTemplates: seed.seedMessageTemplates,
  });
}

let cache: DB | null = null;

export function getDB(): DB {
  if (cache) return cache;
  if (typeof window === "undefined") {
    cache = makeDefault();
    return cache;
  }
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DB>;
      // Merge the defaults first so persisted databases from before the
      // identity source/job tables were introduced are upgraded in place.
      const def = makeDefault();
      cache = {
        ...def,
        ...parsed,
        identitySources: parsed.identitySources ?? def.identitySources,
        identityAnalysisJobs: parsed.identityAnalysisJobs ?? def.identityAnalysisJobs,
        identitySourceIdempotency:
          parsed.identitySourceIdempotency ?? def.identitySourceIdempotency,
        shareLinks: parsed.shareLinks ?? def.shareLinks,
        revokedShareTokens: parsed.revokedShareTokens ?? def.revokedShareTokens,
        generationJobs: parsed.generationJobs ?? def.generationJobs,
        presentationIdempotency: parsed.presentationIdempotency ?? def.presentationIdempotency,
        billingIdempotency: parsed.billingIdempotency ?? def.billingIdempotency,
        exportJobs: parsed.exportJobs ?? def.exportJobs,
      };
      return cache;
    }
  } catch {
    /* fall through */
  }
  cache = makeDefault();
  save();
  return cache;
}

export function save() {
  if (typeof window === "undefined" || !cache) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch (err) {
    throw new StorageQuotaError(
      err instanceof Error ? `تجاوزت سعة تخزين المتصفح: ${err.message}` : undefined,
    );
  }
}

export function resetDB() {
  cache = makeDefault();
  save();
}

export function mutate<T>(fn: (db: DB) => T): T {
  const db = getDB();
  const out = fn(db);
  save();
  // Browser reads re-parse persisted state for fresh object identities so
  // TanStack Query notices changes. In SSR/Bun there is no persistence layer,
  // so retain the mutated in-memory cache instead of resetting to seed data.
  if (typeof window !== "undefined") cache = null;
  return out;
}

/* ---------- session helpers ---------- */

// Token persistence is abstracted behind TokenStore so tests (and a future
// real backend client) can swap implementations without touching callers.
// Default is the localStorage-backed store; tests override via
// `setTokenStore()` before the first auth call.
let tokenStore: TokenStore = new LocalStorageTokenStore();

export function getTokenStore(): TokenStore {
  return tokenStore;
}

export function setTokenStore(next: TokenStore): void {
  tokenStore = next;
}

export function readSession(): StoredSession | null {
  return tokenStore.read();
}

export function writeSession(s: StoredSession | null): void {
  tokenStore.write(s);
}
