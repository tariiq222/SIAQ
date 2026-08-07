import type { Subscription } from "@/services/contracts/types";
import { days } from "./helpers";

export const seedSubscriptions: Subscription[] = [
  { id: "sub-free", userId: "user-free", status: "free", priceSar: 0, monthlyCredits: 0 },
  {
    id: "sub-paid",
    userId: "user-paid",
    status: "active",
    priceSar: 59,
    monthlyCredits: 100,
    currentPeriodStart: days(-10),
    currentPeriodEnd: days(20),
  },
  { id: "sub-agent", userId: "agent-1", status: "free", priceSar: 0, monthlyCredits: 0 },
  {
    id: "sub-admin",
    userId: "admin-1",
    status: "active",
    priceSar: 59,
    monthlyCredits: 100,
    currentPeriodStart: days(-3),
    currentPeriodEnd: days(27),
  },
  {
    id: "sub-deletion",
    userId: "user-deletion",
    status: "active",
    priceSar: 59,
    monthlyCredits: 100,
    currentPeriodStart: days(-23),
    currentPeriodEnd: days(7),
  },
];
