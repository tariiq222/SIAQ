import type { PricingConfig } from "@/services/contracts/types";

export const seedPricing: PricingConfig = {
  costPerSlide: 1,
  freeDailySlides: 5,
  freeAnalysisPages: 10,
  costPerPageBlock: 1,
  pageBlockSize: 10,
  aiTextEdit: 0,
  slideRedesign: 1,
  imageGeneration: 2,
  imageEdit: 1,
  exportPptx: 0,
  exportPdf: 0,
  shareLink: 0,
  reservationPolicy: "reserve_then_charge",
  subscriptionPriceSar: 59,
  subscriptionMonthlyCredits: 100,
  cancellationPolicy: "period_end",
  refundWindowDays: 7,
};
