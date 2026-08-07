import type { Payment } from "@/services/contracts/types";
import { days } from "./helpers";

export const initialPayments: Payment[] = [
  {
    id: "pay-1",
    userId: "user-paid",
    createdAt: days(-10),
    amountSar: 51.3,
    taxSar: 7.7,
    method: "mada",
    status: "paid",
    kind: "subscription",
    reference: "MOY-100234",
    invoiceId: "inv-1",
  },
  {
    id: "pay-2",
    userId: "user-paid",
    createdAt: days(-40),
    amountSar: 51.3,
    taxSar: 7.7,
    method: "applepay",
    status: "paid",
    kind: "subscription",
    reference: "MOY-098221",
    invoiceId: "inv-2",
  },
  {
    id: "pay-3",
    userId: "user-paid",
    createdAt: days(-15),
    amountSar: 68.7,
    taxSar: 10.3,
    method: "card",
    status: "paid",
    kind: "topup",
    reference: "MOY-100112",
    invoiceId: "inv-3",
  },
];
