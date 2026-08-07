# API Contracts — Conventions

هذه الصفحة تلخّص قواعد HTTP التي تلتزم بها الواجهة (`src/services/mocks/*`)
ويجب أن يلتزم بها أي خادم مستقبلي يطابق `docs/openapi.yaml`.

## النقل والمصادقة

- **المسار الأساسي:** `/api/v1`.
- **مصادقة الخادم الحقيقي:** جلسة خادمية opaque تُرسل في Cookie باسم
  `syaaq_session`؛ لا يظهر معرّف الجلسة في JavaScript أو `localStorage`.
  Cookie الإنتاج هو `HttpOnly; Secure; SameSite=Lax` (أو `Strict` حيثما كان
  متوافقاً)، `Path=/`، ومن دون `Domain`.
- **طلبات المتصفح الموثّقة:** تستخدم `credentials: "include"` حتى تُرسل Cookie
  إلى الخادم same-origin. كل عملية موثّقة من نوع
  `POST`/`PUT`/`PATCH`/`DELETE` تعلن في OpenAPI كائن `security` واحداً يجمع
  `cookieAuth: []` و`csrfToken: []` معاً (AND، لا كبدائل OR)، ويرسل الطلب
  `X-CSRF-Token` المطابق للرمز المرتبط بالجلسة؛ يتحقق الخادم من الرمز ومن
  `Origin` أو `Referer`.
- **إعفاء CSRF للمسارات العامة:** العمليات العامة غير الآمنة المعلنة صراحةً
  ضمن قائمة الاستثناءات تحمل `security: []`، ولذلك لا ترسل Cookie جلسة ولا
  `X-CSRF-Token`.
- **دورة الجلسة:** يدوّر الخادم معرّف الجلسة عند تسجيل الدخول/تغيير الحساسية،
  ويُبطل الجلسة عند تسجيل الخروج أو إعادة تعيين كلمة المرور.
- **الاستثناءات العامة:** `/auth/register`, `/auth/login`,
  `/auth/google/authorize`, `/auth/google/callback`,
  `/auth/password/forgot`, `/auth/password/reset`, `/auth/verify-email`,
  والمسارات العامة بلا جلسة `/share/{token}` (GET)،
  `/billing/webhooks/moyasar`, `/mcp/*`, `/billing/plans`,
  `/billing/topups` (GET فقط), `/presentations/types` (GET).
  `resendVerificationEmail` ليس استثناءً ويتطلب Cookie وCSRF.
- **المحاكاة الحالية:** قد تستخدم الـ mock تخزيناً محلياً فقط لمحاكاة الجلسة،
  لكن ذلك ليس عقد النقل الإنتاجي.
- **JSON فقط** للطلب والاستجابة. UTF-8.
- **التواريخ:** ISO 8601 UTC (`2026-07-26T12:34:56Z`). لا توقيت محلّي.
- **المعرّفات:** UUID v4.

## Google OAuth (Authorization Code + PKCE)

- تدفق الدخول بـ Google أصبح **خادم-إلى-خادم** عبر `Authorization Code +
PKCE` (RFC 7636) بدلاً من ID-Token المباشر:
  - `POST /auth/google/authorize` ← `beginGoogleOAuth` (عام، `security: []`):
    يُولِّد الخادم `state` و`nonce` و`codeVerifier`/`codeChallenge` (S256)
    ويخزّنها في معاملة موقّتة جانب الخادم (TTL = 10 دقائق) ثم يثبّتها في
    كوكي `syaaq_google_oauth_tx` (HttpOnly + Secure + SameSite=Lax +
    Path=/). الاستجابة `{data: {authorizationUrl}}` فقط — **لا يُعاد
    `codeVerifier` ولا `nonce` إلى JavaScript**.
  - `POST /auth/google/callback` ← `completeGoogleOAuth` (عام، `security: []`):
    يستلم `{code, state}` فقط، يتحقّق من تطابق `state` وضمن صلاحية
    المعاملة وعدم استهلاكها، يتبادل `code` مع Google باستخدام
    `codeVerifier` المُخزَّن، يتحقّق من `iss`/`aud`/`nonce`/`email_verified`
    ويستهلك المعاملة. عند النجاح يدوّر معرّف الجلسة ويُصدر جلسة
    HttpOnly جديدة كاملة الصلاحيات (`SessionEnvelope`).
  - **أمان:** الفشل (معاملة غير معروفة / مستهلكة / منتهية / فشل التبادل
    / رفض `email_verified`) يُرجع `TOKEN_INVALID` (400) أو
    `UNAUTHORIZED` (401) **بدون كشف معرّف مستخدم ثابت** ولا تفاصيل تعداد.
- `POST /auth/verify-email` (عام) يقبل `{token}` فقط وفترته 24 ساعة
  وعشوائيّته ≥ 128-بت. الأخطاء العامة (`TOKEN_INVALID`) دون كشف قيمة
  الرمز.
- `POST /auth/password/forgot` (عام) ثابت الرد `{sent: true, email}` منعاً
  لتعداد الحسابات. فترة الرمز 30 دقيقة وعشوائيّته ≥ 128-بت.
- `POST /auth/password/reset` (عام) يقبل `{token, password}`، يستهلك
  الرمز، يُبطل كل الجلسات، ويفرض `password.minLength` = 6.
- `POST /auth/verify-email/resend` (Cookie + CSRF) يرجع 204.
- **مسار الجلسات في الواجهة:** يُمنع نقل `codeVerifier`/`nonce` إلى
  JavaScript في أي استجابة؛ على الواجهة فتح `authorizationUrl` في
  نفس التبويب (أو نافذة) ثم `POST /auth/google/callback` بعد إعادة
  التوجيه.

## جلسة الاستعادة المقيَّدة (Restricted Recovery Session)

- عند محاولة دخول لحساب بحالة `pending_deletion` أو `account_suspended`
  (اعتماد بيانات صحيحة) قد يُصدر الخادم **جلسة داخلية مقيَّدة قصيرة
  العمر HttpOnly** قبل إرجاع رمز الخطأ (`PENDING_DELETION` /
  `ACCOUNT_SUSPENDED`). هذه الجلسة **لا تستطيع** الوصول إلى أي endpoint
  من واجهات التطبيق/النطاق (`/identities`, `/presentations`, ...).
- المُسموح لها فقط:
  - `GET /auth/me`
  - `POST /auth/logout`
  - `GET /account/deletion` (ملخّص الحذف)
  - `DELETE /account/deletion` (استرجاع للحالة `pending_deletion` فقط)
- `POST /account/deletion` (بدء الحذف) **مرفوض** من جلسة الاستعادة
  (`403 FORBIDDEN`).
- `DELETE /account/deletion` الناجح يُلوِّر معرّف الجلسة ويُصدر جلسة
  كاملة.
- **لا يُعاد أي معرّف مستخدم ثابت** في تفاصيل الخطأ أو في استجابات
  `/auth/login` / `/auth/google/*` — التعداد محظور.

## استرداد حساب بدون `userId`

- `/account/deletion` (GET/POST/DELETE) **لا يقبل `userId`** في المسار أو
  الـ query ولا يُعيد معرّفاً ثابتاً في رسائل الخطأ. الموضوع دائماً هو
  **الجلسة الحالية فقط** (كاملة أو جلسة استعادة).
- `GET /account/deletion` يُرجع `AccountDeletionSummaryEnvelope`
  (المستخدم + `scheduledAt` nullable + `msRemaining` ≥ 0 + عدد
  العروض/الشرائح/الهويات/التذاكر المعلّقة + حالة الاشتراك).

## الغلاف (Envelope) القياسي

كل استجابة ناجحة:

```json
{ "data": <payload>, "meta": <object?>, "request_id": "uuid" }
```

`meta` موجودة حين يكون الرد مقيّماً (مثلاً ترقيم الصفحات) أو يحتوي
`next_cursor`. `request_id` يعاد صداه من الـ `X-Correlation-Id` إن وُجد،
وإلا يُولَّد من الخادم.

## أخطاء

كل استجابة خطأ:

```json
{
  "error": {
    "code": "INSUFFICIENT_CREDITS",
    "message": "الرسالة العربية المقروءة",
    "details": { "balance": 0, "required": 5 },
    "field_errors": { "email": ["بريد غير صالح"] }
  },
  "request_id": "uuid"
}
```

رموز `code` محصورة في `components.schemas.ErrorCode` ضمن `openapi.yaml`
وتطابق `ApiErrorCode` في `src/services/contracts/errors.ts`.

| الرمز                                            | HTTP | المعنى                                           |
| ------------------------------------------------ | ---- | ------------------------------------------------ |
| `UNAUTHORIZED` / `SESSION_EXPIRED`               | 401  | جلسة منتهية أو غائبة                             |
| `FORBIDDEN`                                      | 403  | الدور الحالي لا يسمح بالعملية                    |
| `NOT_FOUND`                                      | 404  | المورد غير موجود                                 |
| `CONFLICT`                                       | 409  | تعارض حالة (مثلاً بريد مستخدم)                   |
| `VALIDATION`                                     | 422  | فشل التحقق من الحقول (`field_errors`)            |
| `RATE_LIMITED`                                   | 429  | تكرار مفرط                                       |
| `IDENTITY_LIMIT_REACHED`                         | 402  | تجاوز حد الهويات للحساب المجاني                  |
| `INSUFFICIENT_CREDITS`                           | 402  | لا رصيد كافٍ                                     |
| `FREE_DAILY_ONLY_NEW`                            | 409  | لا يمكن استخدام كريديت شهري/مدفوع في هذه العملية |
| `EXPORT_DISABLED` / `SHARE_DISABLED`             | 402  | الميزة تتطلب اشتراكاً مدفوعاً                    |
| `PAYMENT_FAILED`                                 | 402  | فشل مزوّد الدفع                                  |
| `SUBSCRIPTION_EXPIRED` / `SUBSCRIPTION_REQUIRED` | 402  | اشتراك منتهي أو مطلوب                            |
| `ACCOUNT_SUSPENDED`                              | 403  | حساب موقوف                                       |
| `PENDING_DELETION`                               | 409  | الحساب في فترة سماح الحذف                        |
| `SERVER`                                         | 500  | خطأ خادم                                         |
| `OFFLINE`                                        | 0    | لا اتصال (يُرمى من طبقة النقل)                   |

## الترقيم والفلترة والفرز

- الترقيم cursor-based: `?cursor=<opaque>&limit=<n>`. الرد يحمل
  `meta.next_cursor` (غيابه = لا صفحة تالية).
- الفلترة: `?filter[field]=value` أو معاملات مخصصة لكل عملية (مذكورة في
  OpenAPI).
- الفرز: `?sort=-updatedAt,name`. الشرطة تعني تنازلياً.

## Idempotency والارتباط

- **Idempotency-Key** (UUID يفضَّل، طول 8-64) لازم على كل عملية تستهلك كريديت
  أو مالاً. القائمة القانونية المطابقة لـ `operationId` والمسار:
  - `uploadIdentitySource` — `POST /identities/{id}/sources`
  - `importPowerPoint` — `POST /presentations/import`
  - `startGeneration` — `POST /presentations/{id}/generate`
  - `aiEditSlide` — `POST /presentations/{id}/slides/{slideId}/ai-edit`
  - `requestExport` — `POST /presentations/{id}/exports`
  - `upgrade` — `POST /billing/subscription`
  - `purchaseTopup` — `POST /billing/topups`

  الخادم يحفظ النتيجة 24 ساعة ويُعيدها عند تكرار نفس المفتاح بدلاً من
  التنفيذ مرتين.

- **X-Correlation-Id** (UUID اختياري) يُربط بالطلب/الاستجابة ويُسجَّل في
  `AuditEntry.requestId` عند التغييرات الإدارية.

## رموز الحالة الشائعة

- 200, 201, 202, 204
- 400, 401, 402, 403, 404, 409, 422, 429, 500

## الحدود الزمنية والتزامن

- استعلامات التقدم (تحليل هوية، توليد شرائح، تصدير) تستخدم endpoints
  `/analysis`, `/generate/status`, `/exports/{jobId}` بنفس الـ cursor convention.
- يُسمح للعميل بإلغاء عملية غير متزامنة عبر `DELETE` أو `POST` مخصّص حسب
  التوثيق في OpenAPI.

## الكيانات — ملخص

التفاصيل في `docs/domain-models.md` و`docs/openapi.yaml` ضمن `components.schemas`:

- `User`, `Session`
- `GoogleAuthorization`, `GoogleAuthorizationEnvelope`
- `VisualIdentity`, `PresentationType`, `Presentation`, `OutlineItem`,
  `VisualDirection`, `Slide`
- `CreditBalance`, `CreditTx`, `PricingConfig`
- `Subscription`, `Plan`, `TopupPackage`, `Invoice`, `Payment`
- `Notification`, `NotificationPrefs`
- `Ticket`, `TicketMessage`
- `AccountDeletion`, `AccountDeletionSummary`, `AccountDeletionSummaryEnvelope`
- `GenerationJob`, `ExportJob`, `ShareLink`
- `AdminOverview`, `AdminMetrics`, `AdminUserRow`, `AuditEntry`
