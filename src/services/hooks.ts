// SIAQ-local type shim for the React-Query hooks slice. The original project
// implements `useBalance`/`useLedger` on top of @tanstack/react-query; this
// snapshot ships no React dependencies, and the contract tests only bind the
// hook references for compile-time signature checks (never invoking them), so
// the exact runtime return shape is irrelevant here.

import type { ApiEnvelope, CreditBalance, CreditLedgerEntry } from "./contracts/types";

export interface QueryResult<T> {
  data?: T;
  isPending: boolean;
  isError: boolean;
}

export function useBalance(userId?: string): QueryResult<ApiEnvelope<CreditBalance>> {
  void userId;
  throw new Error("useBalance is a compile-time contract shim — not callable");
}

export function useLedger(userId?: string): QueryResult<ApiEnvelope<CreditLedgerEntry[]>> {
  void userId;
  throw new Error("useLedger is a compile-time contract shim — not callable");
}
