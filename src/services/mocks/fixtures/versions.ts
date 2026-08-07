import type { PresentationVersion } from "@/services/contracts/types";
import { days } from "./helpers";
import { p1Slides } from "./presentations";

export const initialVersions: PresentationVersion[] = [
  {
    id: "v-1",
    presentationId: "pres-1",
    createdAt: days(-2),
    source: "manual",
    label: "قبل مراجعة المدير المالي",
    snapshot: { title: "خطة نمو 2026 — مسودة", slides: p1Slides.slice(0, 6) },
  },
  {
    id: "v-2",
    presentationId: "pres-1",
    createdAt: days(-4),
    source: "ai",
    label: "الإصدار الأول من المساعد",
    snapshot: { title: "خطة نمو 2026", slides: p1Slides.slice(0, 5) },
  },
];
