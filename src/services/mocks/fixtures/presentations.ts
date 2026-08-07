import { newSlideId } from "@/lib/ids";
import type { GenerationJob, Presentation, ShareLink, Slide } from "@/services/contracts/types";
import { days, hours } from "./helpers";

const mkSlide = (
  order: number,
  title: string,
  body: string,
  bullets: string[],
  layout: Slide["layout"] = "content",
): Slide => ({
  id: newSlideId(order),
  order,
  title,
  status: "done",
  layout,
  body,
  bullets,
});

const p1Slides: Slide[] = [
  mkSlide(
    0,
    "خطة نمو 2026",
    "رؤية مؤسسة رؤية للربع الأول",
    ["نمو 32% في القطاع الخاص", "توسّع لثلاث مدن جديدة"],
    "cover",
  ),
  mkSlide(
    1,
    "الوضع الحالي",
    "ملخص أداء الربع السابق",
    ["إيرادات 12.4 مليون", "معدل رضا 91%", "٣ منتجات جديدة"],
    "stats",
  ),
  mkSlide(2, "الفرصة", "قطاعات لم نصل إليها بعد", ["التعليم", "الصحة", "القطاع غير الربحي"]),
  mkSlide(3, "الحل المقترح", "فريق نمو مخصص بثلاث خلايا", [
    "خلية مبيعات",
    "خلية شراكات",
    "خلية محتوى",
  ]),
  mkSlide(4, "خطة التنفيذ", "المراحل الرئيسية خلال ٩ أشهر", [
    "الشهر ١-٣: الفريق",
    "الشهر ٤-٦: الإطلاق",
    "الشهر ٧-٩: التوسّع",
  ]),
  mkSlide(5, "المؤشرات", "كيف نقيس النجاح", ["MRR", "CAC", "NPS"], "stats"),
  mkSlide(6, "الميزانية", "استثمار ٢.٨ مليون ريال", ["رواتب ١.٢", "تسويق ٩٠٠ك", "أدوات ٧٠٠ك"]),
  mkSlide(
    7,
    "الخاتمة",
    "الخطوة التالية: مراجعة مجلس الإدارة",
    ["اعتماد الميزانية", "بدء التوظيف", "إطلاق الحملة"],
    "closing",
  ),
];

const p2Slides: Slide[] = [
  mkSlide(
    0,
    "منصة رؤية للتحليلات",
    "عرض استثماري — الجولة (أ)",
    ["نستهدف ٥ ملايين دولار", "تقييم ٢٥ مليون"],
    "cover",
  ),
  mkSlide(1, "المشكلة", "الشركات الصغيرة لا تملك أدوات تحليل بالعربية", [
    "٧٨% تعتمد على Excel",
    "٦٢% تفتقد لوحة تحكم",
  ]),
  mkSlide(2, "الحل", "منصة SaaS بالعربية أولاً", [
    "اتصال بالبنوك المحلية",
    "تقارير مطابقة لهيئة الزكاة",
    "تعلّم آلي",
  ]),
  mkSlide(
    3,
    "السوق",
    "١٤٠ألف منشأة مستهدفة في السعودية",
    ["حجم السوق ٤٢٠ م$", "نمو ١٨% سنويًا"],
    "stats",
  ),
  mkSlide(4, "المنتج", "لقطات من المنصة", ["لوحات تفاعلية", "تنبيهات ذكية"]),
  mkSlide(5, "نموذج الأعمال", "اشتراك شهري + خدمات مضافة", [
    "Basic 199",
    "Pro 599",
    "Enterprise حسب الحجم",
  ]),
  mkSlide(6, "الفريق", "٤ مؤسسين، ١٢ موظفًا", ["خبرة ٤٥ سنة مجتمعة"]),
  mkSlide(7, "خارطة الطريق", "الاثنا عشر شهرًا القادمة", ["إطلاق النسخة ٣.٠", "توسّع للإمارات"]),
  mkSlide(8, "الطلب", "٥ مليون دولار مقابل ٢٠%", ["توظيف الفريق", "تسويق أداء"], "closing"),
];

const p3Slides: Slide[] = [
  mkSlide(0, "تقرير الربع الرابع", "ملخص تنفيذي — ديسمبر ٢٠٢٥", ["أهداف تم تحقيقها ٧/٩"], "cover"),
  mkSlide(
    1,
    "أبرز الأرقام",
    "لمحة سريعة",
    ["إيرادات ٤.٢م", "عملاء نشطون ١٢٤٠", "CSAT 94%"],
    "stats",
  ),
  mkSlide(2, "ما نجح", "المبادرات ذات الأثر الأكبر", [
    "حملة العودة للمدارس",
    "شراكة اثنين من المصارف",
  ]),
  mkSlide(3, "ما لم ينجح", "دروس مستفادة", ["إطلاق البودكاست", "الحدث في جدة"]),
  mkSlide(4, "الربع القادم", "أولويات الفريق", ["ميزة الفوترة", "دخول قطاع التعليم"], "closing"),
];

export const initialPresentations: Presentation[] = [
  {
    id: "pres-1",
    userId: "user-paid",
    identityId: "id-paid-default",
    typeKey: "strategy",
    title: "خطة نمو 2026",
    status: "ready",
    createdAt: days(-8),
    updatedAt: days(-1),
    contentPrompt: "خطة نمو للربع الأول من ٢٠٢٦ لمؤسسة رؤية",
    sources: [],
    outline: p1Slides.map((s, i) => ({ id: `o-${i}`, order: i, title: s.title, purpose: s.body })),
    slides: p1Slides,
    selectedDirectionId: undefined,
    shareToken: "share_growth2026",
  },
  {
    id: "pres-2",
    userId: "user-paid",
    identityId: "id-paid-default",
    typeKey: "pitch",
    title: "عرض استثماري — منصة رؤية",
    status: "ready",
    createdAt: days(-20),
    updatedAt: days(-3),
    contentPrompt: "عرض جولة استثمارية أولى",
    sources: [],
    outline: p2Slides.map((s, i) => ({ id: `o2-${i}`, order: i, title: s.title, purpose: s.body })),
    slides: p2Slides,
  },
  {
    id: "pres-3",
    userId: "user-paid",
    identityId: "id-paid-marketing",
    typeKey: "exec",
    title: "تقرير الربع الرابع",
    status: "ready",
    createdAt: days(-40),
    updatedAt: days(-10),
    contentPrompt: "تقرير تنفيذي مختصر عن ديسمبر ٢٠٢٥",
    sources: [],
    outline: p3Slides.map((s, i) => ({ id: `o3-${i}`, order: i, title: s.title, purpose: s.body })),
    slides: p3Slides,
  },
  {
    id: "pres-4",
    userId: "user-paid",
    identityId: "id-paid-default",
    typeKey: "training",
    title: "ورشة الذكاء الاصطناعي للمبتدئين",
    status: "generating",
    createdAt: days(-1),
    updatedAt: hours(-2),
    contentPrompt: "ورشة تدريبية ليومين",
    sources: [],
    outline: [],
    slides: [
      mkSlide(
        0,
        "مقدمة",
        "أهلاً بكم في ورشة الذكاء الاصطناعي",
        ["اليوم الأول: الأساسيات"],
        "cover",
      ),
      mkSlide(1, "ما هو الذكاء الاصطناعي؟", "تعريف مبسّط", [
        "أنظمة تحاكي التفكير",
        "تعتمد على البيانات",
      ]),
      {
        id: "sl-x-3",
        order: 2,
        title: "أنواع النماذج",
        status: "queued",
        layout: "content",
        body: "",
        bullets: [],
      },
      {
        id: "sl-x-4",
        order: 3,
        title: "تطبيقات عملية",
        status: "queued",
        layout: "content",
        body: "",
        bullets: [],
      },
    ],
  },
  {
    id: "pres-deletion-1",
    userId: "user-deletion",
    identityId: "id-deletion-default",
    typeKey: "pitch",
    title: "عرض منتج جديد — إطلاق تجريبي",
    status: "ready",
    createdAt: days(-35),
    updatedAt: days(-4),
    contentPrompt: "عرض قصير لجولة الإطلاق التجريبي",
    sources: [],
    outline: [
      { id: "od-0", order: 0, title: "لمحة عن المنتج", purpose: "تعريف موجز" },
      { id: "od-1", order: 1, title: "الميزات الأساسية", purpose: "أهم 3 ميزات" },
      { id: "od-2", order: 2, title: "السوق المستهدف", purpose: "الفئة والشريحة" },
      { id: "od-3", order: 3, title: "الجدول الزمني", purpose: "المراحل القادمة" },
    ],
    slides: [
      mkSlide(
        0,
        "لمحة عن المنتج",
        "تعريف موجز بالمنتج وفكرته",
        ["حل لمشكلة الشراء المتكرر", "تجربة موحّدة بين المتاجر"],
        "cover",
      ),
      mkSlide(1, "الميزات الأساسية", "أهم ثلاث ميزات تميّز المنتج", [
        "تكامل فوري مع أكثر من 30 متجرًا",
        "تسعير ذكي حسب الاستخدام",
        "دعم عربي كامل",
      ]),
      mkSlide(2, "السوق المستهدف", "الفئة الأساسية والفرص", ["شريحة 25-40 في السعودية"]),
      mkSlide(3, "الجدول الزمني", "المراحل القادمة للإطلاق", [
        "تجربة مغلقة — الشهر القادم",
        "إطلاق عام — الربع الثالث",
      ]),
    ],
  },
  {
    id: "pres-deletion-2",
    userId: "user-deletion",
    identityId: "id-deletion-default",
    typeKey: "training",
    title: "تدريب الفريق الجديد — مقدمة",
    status: "ready",
    createdAt: days(-60),
    updatedAt: days(-7),
    contentPrompt: "شرائح تعريفية للموظفين الجدد",
    sources: [],
    outline: [
      { id: "od2-0", order: 0, title: "أهلاً بكم", purpose: "ترحيب" },
      { id: "od2-1", order: 1, title: "قيمنا", purpose: "الثقافة المؤسسية" },
      { id: "od2-2", order: 2, title: "أدوات العمل", purpose: "ما ستستخدمونه يوميًا" },
      { id: "od2-3", order: 3, title: "الخطوات الأولى", purpose: "ماذا تفعلون غدًا" },
    ],
    slides: [
      mkSlide(
        0,
        "أهلاً بكم في الفريق",
        "نرحّب بانضمامكم اليوم",
        ["اليوم الأول من رحلتكم معنا", "ستتعرفون على ثقافتنا وأدواتنا"],
        "cover",
      ),
      mkSlide(1, "قيمنا المؤسسية", "ما نؤمن به", [
        "العميل أولاً",
        "الشفافية في كل قرار",
        "السرعة دون التضحية بالجودة",
      ]),
      mkSlide(2, "أدوات العمل الأساسية", "ستستخدمونها يوميًا", [
        "منصة إدارة المشاريع",
        "أداة التواصل الفوري",
        "مكتبة المرجعيات",
      ]),
      mkSlide(3, "الخطوات الأولى", "ماذا تفعلون هذا الأسبوع", [
        "إعداد بيئة العمل",
        "اجتماع التعارف مع الفريق",
        "مهمتك التدريبية الأولى",
      ]),
    ],
  },
];

export const initialGenerationJobs: Record<string, GenerationJob> = {
  "pres-4": {
    presentationId: "pres-4",
    status: "running",
    progress: 50,
    remainingSlides: 2,
    updatedAt: hours(-2),
  },
};

export const initialShareLinks: ShareLink[] = [
  {
    token: "share_growth2026",
    url: "https://syaaq.local/share/share_growth2026",
    createdAt: days(-1),
  },
];

export { p1Slides };
