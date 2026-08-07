import type {
  AgentSettings,
  ExportSettings,
  MessageTemplate,
  SecuritySettings,
  TaxSettings,
} from "@/services/contracts/types";

export const seedExportSettings: ExportSettings = {
  pptxEnabled: true,
  pdfEnabled: true,
  shareEnabled: true,
};

export const seedTax: TaxSettings = { mode: "inclusive", ratePct: 15 };

export const seedSecuritySettings: SecuritySettings = {
  sessionTimeoutMinutes: 60,
  maxLoginAttempts: 5,
  signupEnabled: true,
  emailVerificationRequired: false,
};

export const seedMessageTemplates: MessageTemplate[] = [
  {
    key: "welcome",
    subject: "أهلاً بك في سياق",
    body: "مرحباً {{name}}! رصيدك اليومي المجاني جاهز — ابدأ أول عرض تقديمي بهويتك البصرية.",
    active: true,
  },
  {
    key: "subscription_renewal",
    subject: "تجديد اشتراكك",
    body: "ينتهي اشتراكك قريباً. جدّده لتبقى رصيدك الشهري متاحاً دون انقطاع.",
    active: true,
  },
  {
    key: "credits_low",
    subject: "رصيدك يقترب من النفاد",
    body: "بقي لديك رصيد قليل. اشحن الآن لمواصلة إنشاء عروضك.",
    active: true,
  },
];

export const seedAgentSettings: AgentSettings = {
  defaultModel: "claude-sonnet-4-5",
  prompts: {
    outline: "حلّل المصادر واخرج مخطط عرض تقديمي واضح الأهداف والجمهور والرسالة الأساسية.",
    direction: "اقترح ثلاثة اتجاهات بصرية متوافقة مع هوية العميل وخاطب الجمهور المستهدف.",
    generate: "ولّد شريحة احترافية متّسقة مع النص والاتجاه البصري المختار، بلغة عربية سليمة.",
    refine: "حسّن المحتوى والتصميم مع الحفاظ على الهوية البصرية وبدون تغيير الرسالة.",
  },
};
