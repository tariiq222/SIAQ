import type { Invoice } from "@/services/contracts/types";
import { days } from "./helpers";

export const initialInvoices: Invoice[] = [
  {
    id: "inv-1",
    userId: "user-paid",
    paymentId: "pay-1",
    number: "INV-2026-0034",
    issuedAt: days(-10),
    amountSar: 51.3,
    taxSar: 7.7,
    totalSar: 59,
    lineItems: [{ description: "اشتراك شهري — Pro", amountSar: 51.3 }],
  },
  {
    id: "inv-2",
    userId: "user-paid",
    paymentId: "pay-2",
    number: "INV-2025-0221",
    issuedAt: days(-40),
    amountSar: 51.3,
    taxSar: 7.7,
    totalSar: 59,
    lineItems: [{ description: "اشتراك شهري — Pro", amountSar: 51.3 }],
  },
  {
    id: "inv-3",
    userId: "user-paid",
    paymentId: "pay-3",
    number: "INV-2026-0035",
    issuedAt: days(-15),
    amountSar: 68.7,
    taxSar: 10.3,
    totalSar: 79,
    lineItems: [{ description: "إضافة رصيد: ١٥٠", amountSar: 68.7 }],
  },
];
