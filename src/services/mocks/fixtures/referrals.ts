import type { Referral, ReferralConfig } from "@/services/contracts/types";
import { days } from "./helpers";

export const seedReferrals: Referral[] = [
  {
    id: "ref-1",
    referrerId: "user-free",
    inviteeId: "user-paid",
    code: "SARAH-14",
    status: "fulfilled",
    signupRewardPaid: true,
    subscriptionRewardPaid: true,
    inviteeSubscribedAt: days(-85),
    createdAt: days(-90),
  },
  {
    id: "ref-2",
    referrerId: "user-paid",
    inviteeId: "user-suspended",
    code: "KHALED-90",
    status: "pending",
    signupRewardPaid: true,
    subscriptionRewardPaid: false,
    createdAt: days(-40),
  },
];

export const seedReferralConfig: ReferralConfig = {
  enabled: true,
  inviteeSignupCredits: 10,
  referrerSubscriptionCredits: 50,
  inviteeSubscriptionCredits: 25,
};
