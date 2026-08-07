// Canonical CreditsApi mock — maps 1:1 onto the frozen `docs/openapi.yaml`
// credits operations.
//
//   * Current-principal (session-derived, ownership-enforced): balance,
//     ledger. `GET /credits/balance` and `GET /credits/ledger` carry no
//     `userId` in the OpenAPI contract, so ownership is derived from the
//     active full-session principal exactly like BillingApi/PresentationApi —
//     there is no way for a caller to target another user.
//   * Public read-only (no session required): pricing, estimateFileAnalysis.
//
// `ledger` returns detached clones: mutating a returned entry must never
// leak back into the store.

import { ApiError } from "@/services/contracts/errors";
import type {
  ApiEnvelope,
  CreditBalance,
  CreditLedgerEntry,
  User,
} from "@/services/contracts/types";
import { getDB, readSession } from "./../store";
import { envelope, wait } from "./../latency";
import { computeBalance } from "./helpers";

type ActivePrincipal = { session: NonNullable<ReturnType<typeof readSession>>; user: User };

/** Active full-session principal. Mirrors the BillingApi/PresentationApi
 *  gate: a missing/expired session throws UNAUTHORIZED; a restricted access
 *  mode or non-active account throws FORBIDDEN. */
function requirePrincipal(): ActivePrincipal {
  const session = readSession();
  if (!session) throw new ApiError("UNAUTHORIZED", "يلزم تسجيل الدخول");
  const expiresAt = new Date(session.expiresAt).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  }
  if (session.accessMode !== "full") {
    throw new ApiError("FORBIDDEN", "لا يمكن تنفيذ هذا الإجراء من هذه الجلسة");
  }
  const user = getDB().users.find((candidate) => candidate.id === session.userId);
  if (!user) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  if (user.status !== "active") throw new ApiError("FORBIDDEN", "الحساب غير متاح");
  return { session, user };
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export const creditsApi = {
  async balance(): Promise<ApiEnvelope<CreditBalance>> {
    await wait(80);
    const { user } = requirePrincipal();
    return envelope(computeBalance(user.id));
  },
  async ledger(): Promise<ApiEnvelope<CreditLedgerEntry[]>> {
    await wait(100);
    const { user } = requirePrincipal();
    return envelope(
      getDB()
        .ledger.filter((e) => e.userId === user.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .map(clone),
    );
  },
  async pricing() {
    await wait(60);
    return envelope(getDB().pricing);
  },
  async estimateFileAnalysis(pages: number) {
    await wait(100);
    const { freeAnalysisPages, pageBlockSize, costPerPageBlock } = getDB().pricing;
    const chargeable = Math.max(0, pages - freeAnalysisPages);
    const blocks = Math.ceil(chargeable / pageBlockSize);
    return envelope({
      pages,
      freePages: Math.min(pages, freeAnalysisPages),
      chargeablePages: chargeable,
      credits: blocks * costPerPageBlock,
    });
  },
};
