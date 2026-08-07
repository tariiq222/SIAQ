import type { CreditLedgerEntry } from "@/services/contracts/types";
import { days } from "./helpers";
import { seedPricing } from "./pricing";

export const initialLedger: CreditLedgerEntry[] = (() => {
  const entries: CreditLedgerEntry[] = [];
  let monthlyBalance = 100;
  for (let d = 29; d >= 0; d--) {
    const use = [3, 0, 1, 2, 0, 3, 1, 0, 4, 2, 0, 0, 1, 3, 0, 2][d % 16];
    if (use === 0) continue;
    const freeTake = Math.min(use, seedPricing.freeDailySlides);
    entries.push({
      id: `led-${d}-free`,
      userId: "user-paid",
      createdAt: days(-d),
      reason: "slide_generation",
      amount: -freeTake,
      source: "free_daily",
      presentationId: d % 4 === 0 ? "pres-1" : "pres-2",
      balanceBefore: seedPricing.freeDailySlides,
      balanceAfter: seedPricing.freeDailySlides - freeTake,
      status: "consumed",
    });

    const monthlyTake = use - freeTake;
    if (monthlyTake <= 0) continue;
    entries.push({
      id: `led-${d}-monthly`,
      userId: "user-paid",
      createdAt: days(-d),
      reason: "slide_generation",
      amount: -monthlyTake,
      source: "monthly",
      presentationId: d % 4 === 0 ? "pres-1" : "pres-2",
      balanceBefore: monthlyBalance,
      balanceAfter: monthlyBalance - monthlyTake,
      status: "consumed",
    });
    monthlyBalance -= monthlyTake;
  }
  entries.push(
    {
      id: "led-ref-signup-paid",
      userId: "user-paid",
      createdAt: days(-90),
      reason: "referral_signup",
      amount: 10,
      source: "referral",
      balanceBefore: 0,
      balanceAfter: 10,
      status: "consumed",
      note: "reward:ref-1",
    },
    {
      id: "led-ref-sub-inviter",
      userId: "user-free",
      createdAt: days(-85),
      reason: "referral_subscription",
      amount: 50,
      source: "referral",
      balanceBefore: 0,
      balanceAfter: 50,
      status: "consumed",
      note: "reward:ref-1",
    },
    {
      id: "led-ref-sub-invitee",
      userId: "user-paid",
      createdAt: days(-85),
      reason: "referral_subscription",
      amount: 25,
      source: "referral",
      balanceBefore: 10,
      balanceAfter: 35,
      status: "consumed",
      note: "reward:ref-1",
    },
  );
  return entries;
})();
