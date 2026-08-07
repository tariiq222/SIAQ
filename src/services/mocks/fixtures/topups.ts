import type { TopupPackage } from "@/services/contracts/types";

export const seedTopups: TopupPackage[] = [
  {
    id: "topup-50",
    nameKey: "topup.small",
    credits: 50,
    priceSar: 29,
    expiryMonths: 3,
    active: true,
    order: 0,
  },
  {
    id: "topup-150",
    nameKey: "topup.medium",
    credits: 150,
    priceSar: 79,
    expiryMonths: 3,
    active: true,
    order: 1,
  },
  {
    id: "topup-400",
    nameKey: "topup.large",
    credits: 400,
    priceSar: 199,
    expiryMonths: 3,
    active: true,
    order: 2,
  },
];
