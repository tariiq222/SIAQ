import { ApiError } from "@/services/contracts/errors";
import type { AdminApi } from "@/services/registry";
import type {
  AgentSettings,
  ApiEnvelope,
  CreditLedgerEntry,
  ExportSettings,
  Invoice,
  MarketingMetrics,
  MessageTemplate,
  Notification,
  NotificationPreferences,
  Payment,
  PresentationType,
  PresentationTypeKey,
  Referral,
  ReferralConfig,
  SecuritySettings,
  TaxSettings,
  TicketCategoryConfig,
  TicketStatusConfig,
  TopupPackage,
  User,
  VisualDirectionTemplate,
} from "@/services/contracts/types";
import { getDB, mutate, readSession, DEFAULT_NOTIFICATION_PREFS } from "./../store";
import { envelope, uid, wait } from "./../latency";
import { totalAvailableCredits } from "./helpers";

const adminApiBase = {
  async overview() {
    await wait(200);
    const db = getDB();
    return envelope({
      totalUsers: db.users.length,
      activeSubs: db.subscriptions.filter((s) => s.status === "active").length,
      freeUsers: db.users.filter((u) => u.subscriptionTier === "free").length,
      mrrSar: db.subscriptions
        .filter((s) => s.status === "active")
        .reduce((a, s) => a + s.priceSar, 0),
      presentations: db.presentations.length,
      slides: db.presentations.reduce((a, p) => a + p.slides.length, 0),
      creditsConsumed: db.ledger
        .filter((e) => e.amount < 0)
        .reduce((a, e) => a + Math.abs(e.amount), 0),
      openTickets: db.tickets.filter((t) => !["resolved", "closed"].includes(t.statusKey)).length,
    });
  },
  async listUsers() {
    await wait(120);
    return envelope(getDB().users);
  },
  async getUser(id: string) {
    await wait(120);
    const db = getDB();
    const user = db.users.find((x) => x.id === id);
    if (!user) throw new ApiError("NOT_FOUND", "المستخدم غير موجود");
    return envelope({ ...user, lastLoginAt: undefined });
  },
  async updateUser(id: string, patch: Partial<Pick<User, "role" | "subscriptionTier" | "status">>) {
    await wait(150);
    return envelope(
      mutate((d) => {
        const u = d.users.find((x) => x.id === id);
        if (!u) throw new ApiError("NOT_FOUND", "المستخدم غير موجود");
        Object.assign(u, patch);
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_user",
          entityType: "user",
          entityId: id,
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: patch,
        });
        return u;
      }),
    );
  },
  async setUserStatus(id: string, status: User["status"]) {
    await wait(150);
    return envelope(
      mutate((d) => {
        const u = d.users.find((x) => x.id === id);
        if (!u) throw new ApiError("NOT_FOUND", "المستخدم غير موجود");
        u.status = status;
        return u;
      }),
    );
  },
  async updatePricing(patch: Partial<import("@/services/contracts/types").PricingConfig>) {
    await wait(150);
    return envelope(
      mutate((d) => {
        const before = { ...d.pricing };
        d.pricing = { ...d.pricing, ...patch };
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_pricing",
          entityType: "pricing",
          entityId: "global",
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          before,
          after: patch,
        });
        return d.pricing;
      }),
    );
  },
  async getPricing() {
    await wait(80);
    return envelope({ ...getDB().pricing });
  },

  async auditLog(params?: import("@/services/registry").AuditQuery) {
    await wait(100);
    let entries = [...getDB().audit].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    if (params?.actorRole) entries = entries.filter((e) => e.actorRole === params.actorRole);
    if (params?.action) entries = entries.filter((e) => e.action.includes(params.action!));
    if (params?.from) entries = entries.filter((e) => e.createdAt >= params.from!);
    if (params?.to) entries = entries.filter((e) => e.createdAt <= params.to!);
    return envelope(entries);
  },
};
export const adminApi = adminApiBase as AdminApi;

Object.assign(adminApi, {
  async grantCredits(userId: string, amount: number, reason?: string) {
    await wait(200);
    const db = getDB();
    if (!db.users.some((u) => u.id === userId)) {
      throw new ApiError("NOT_FOUND", "المستخدم غير موجود");
    }
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new ApiError("VALIDATION", "يجب أن يكون المبلغ رقماً صحيحاً موجباً");
    }
    const now = new Date().toISOString();
    const entry = mutate((d) => {
      const balanceBefore = totalAvailableCredits(userId);
      const created: CreditLedgerEntry = {
        id: uid(),
        userId,
        createdAt: now,
        reason: "admin_adjustment",
        amount,
        source: "topup",
        balanceBefore,
        balanceAfter: balanceBefore + amount,
        status: "consumed",
        note: reason,
      };
      d.ledger.push(created);
      d.audit.push({
        id: uid(),
        actorId: readSession()?.userId ?? "system",
        actorRole: "admin",
        action: "grant_credits",
        entityType: "user",
        entityId: userId,
        createdAt: now,
        ipAddress: "127.0.0.1",
        requestId: uid(),
        after: { amount, note: reason },
      });
      return created;
    });
    return envelope(entry);
  },
  async listTypes() {
    await wait(60);
    return envelope(getDB().presentationTypes);
  },
  async updateType(
    key: string,
    patch: Partial<import("@/services/contracts/types").PresentationType>,
  ) {
    await wait(120);
    return envelope(
      mutate((d) => {
        const t = d.presentationTypes.find((x) => x.key === key);
        if (!t) throw new ApiError("NOT_FOUND", "النوع غير موجود");
        Object.assign(t, patch);
        return t;
      }),
    );
  },
  async updateTopup(id: string, patch: Partial<import("@/services/contracts/types").TopupPackage>) {
    await wait(120);
    return envelope(
      mutate((d) => {
        const p = d.topups.find((x) => x.id === id);
        if (!p) throw new ApiError("NOT_FOUND", "الباقة غير موجودة");
        Object.assign(p, patch);
        return p;
      }),
    );
  },
});

Object.assign(adminApi, {
  async metrics() {
    await wait(150);
    const db = getDB();
    const now = Date.now();
    const day = 86_400_000;
    const days: { date: string; consumed: number; granted: number }[] = [];
    for (let i = 13; i >= 0; i--) {
      const start = now - i * day;
      const end = start + day;
      const inWindow = db.ledger.filter((e) => {
        const t = new Date(e.createdAt).getTime();
        return t >= start && t < end;
      });
      days.push({
        date: new Date(start).toISOString().slice(0, 10),
        consumed: inWindow.filter((e) => e.amount < 0).reduce((a, e) => a + Math.abs(e.amount), 0),
        granted: inWindow.filter((e) => e.amount > 0).reduce((a, e) => a + e.amount, 0),
      });
    }
    const statusMap: Record<string, number> = {};
    db.presentations.forEach((p) => {
      statusMap[p.status] = (statusMap[p.status] ?? 0) + 1;
    });
    const statusDist = Object.entries(statusMap).map(([k, v]) => ({ status: k, count: v }));
    const paidCount = db.users.filter((u) => u.subscriptionTier === "paid").length;
    const freeCount = db.users.filter((u) => u.subscriptionTier === "free").length;
    const subSplit = [
      { key: "paid", count: paidCount },
      { key: "free", count: freeCount },
    ];
    const consumedByUser = new Map<string, number>();
    db.ledger.forEach((e) => {
      if (e.amount < 0)
        consumedByUser.set(e.userId, (consumedByUser.get(e.userId) ?? 0) + Math.abs(e.amount));
    });
    const topConsumers = Array.from(consumedByUser.entries())
      .map(([userId, credits]) => {
        const u = db.users.find((x) => x.id === userId);
        return {
          userId,
          name: u?.name ?? userId.slice(-6),
          tier: u?.subscriptionTier ?? "free",
          credits,
        };
      })
      .sort((a, b) => b.credits - a.credits)
      .slice(0, 5);
    const sevenDaysAgo = now - 7 * day;
    const newUsers7d = db.users.filter(
      (u) => new Date(u.createdAt).getTime() >= sevenDaysAgo,
    ).length;
    const newPres7d = db.presentations.filter(
      (p) => new Date(p.createdAt).getTime() >= sevenDaysAgo,
    ).length;
    return envelope({ days, statusDist, subSplit, topConsumers, newUsers7d, newPres7d });
  },
});

Object.assign(adminApi, {
  async getExportSettings(): Promise<ApiEnvelope<ExportSettings>> {
    await wait(60);
    return envelope(getDB().exportSettings);
  },
  async updateExportSettings(patch: Partial<ExportSettings>): Promise<ApiEnvelope<ExportSettings>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.exportSettings = { ...d.exportSettings, ...patch };
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_export_settings",
          entityType: "export_settings",
          entityId: "global",
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: patch,
        });
        return d.exportSettings;
      }),
    );
  },
  async getTaxSettings(): Promise<ApiEnvelope<TaxSettings>> {
    await wait(60);
    return envelope(getDB().tax);
  },
  async updateTaxSettings(patch: Partial<TaxSettings>): Promise<ApiEnvelope<TaxSettings>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.tax = { ...d.tax, ...patch };
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_tax_settings",
          entityType: "tax_settings",
          entityId: "global",
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: patch,
        });
        return d.tax;
      }),
    );
  },
  async getNotificationPrefs(): Promise<ApiEnvelope<NotificationPreferences>> {
    await wait(60);
    // Always return a detached copy: callers must not be able to mutate the
    // shared canonical fallback (or the live admin-default record) without
    // going through updateNotificationPrefs.
    const prefs = getDB().notificationPrefs["admin-default"];
    return envelope(prefs ? { ...prefs } : { ...DEFAULT_NOTIFICATION_PREFS });
  },
  async updateNotificationPrefs(
    patch: Partial<NotificationPreferences>,
  ): Promise<ApiEnvelope<NotificationPreferences>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const current = d.notificationPrefs["admin-default"] ?? DEFAULT_NOTIFICATION_PREFS;
        const next = { ...current, ...patch };
        d.notificationPrefs["admin-default"] = next;
        return next;
      }),
    );
  },
});

Object.assign(adminApi, {
  async listTicketStatuses(): Promise<ApiEnvelope<TicketStatusConfig[]>> {
    await wait(60);
    return envelope([...getDB().ticketStatuses].sort((a, b) => a.order - b.order));
  },
  async listTicketCategories(): Promise<ApiEnvelope<TicketCategoryConfig[]>> {
    await wait(60);
    return envelope([...getDB().ticketCategories].sort((a, b) => a.order - b.order));
  },
  async createTicketStatus(input: TicketStatusConfig): Promise<ApiEnvelope<TicketStatusConfig>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        if (d.ticketStatuses.find((s) => s.key === input.key)) {
          throw new ApiError("CONFLICT", "المفتاح مستخدم");
        }
        d.ticketStatuses.push({ ...input });
        return input;
      }),
    );
  },
  async deleteTicketStatus(key: string): Promise<ApiEnvelope<{ ok: true }>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const inUse = d.tickets.find((t) => t.statusKey === key);
        if (inUse) throw new ApiError("CONFLICT", "الحالة مستخدمة في تذكرة");
        d.ticketStatuses = d.ticketStatuses.filter((s) => s.key !== key);
        return { ok: true };
      }),
    );
  },
  async reorderTicketStatuses(orderedKeys: string[]): Promise<ApiEnvelope<TicketStatusConfig[]>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const byKey = new Map(d.ticketStatuses.map((s) => [s.key, s]));
        orderedKeys.forEach((k, idx) => {
          const s = byKey.get(k);
          if (s) s.order = idx;
        });
        return [...d.ticketStatuses].sort((a, b) => a.order - b.order);
      }),
    );
  },
  async createTicketCategory(
    input: TicketCategoryConfig,
  ): Promise<ApiEnvelope<TicketCategoryConfig>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        if (d.ticketCategories.find((c) => c.key === input.key)) {
          throw new ApiError("CONFLICT", "المفتاح مستخدم");
        }
        d.ticketCategories.push({ ...input });
        return input;
      }),
    );
  },
  async deleteTicketCategory(key: string): Promise<ApiEnvelope<{ ok: true }>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const inUse = d.tickets.find((t) => t.categoryKey === key);
        if (inUse) throw new ApiError("CONFLICT", "الفئة مستخدمة في تذكرة");
        d.ticketCategories = d.ticketCategories.filter((c) => c.key !== key);
        return { ok: true };
      }),
    );
  },
  async reorderTicketCategories(
    orderedKeys: string[],
  ): Promise<ApiEnvelope<TicketCategoryConfig[]>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const byKey = new Map(d.ticketCategories.map((c) => [c.key, c]));
        orderedKeys.forEach((k, idx) => {
          const c = byKey.get(k);
          if (c) c.order = idx;
        });
        return [...d.ticketCategories].sort((a, b) => a.order - b.order);
      }),
    );
  },
  async updateTicketStatus(
    key: string,
    patch: Partial<TicketStatusConfig>,
  ): Promise<ApiEnvelope<TicketStatusConfig>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const s = d.ticketStatuses.find((x) => x.key === key);
        if (!s) throw new ApiError("NOT_FOUND", "الحالة غير موجودة");
        Object.assign(s, patch);
        return s;
      }),
    );
  },
  async updateTicketCategory(
    key: string,
    patch: Partial<TicketCategoryConfig>,
  ): Promise<ApiEnvelope<TicketCategoryConfig>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const c = d.ticketCategories.find((x) => x.key === key);
        if (!c) throw new ApiError("NOT_FOUND", "الفئة غير موجودة");
        Object.assign(c, patch);
        return c;
      }),
    );
  },
});

Object.assign(adminApi, {
  async listDirectionTemplates(): Promise<ApiEnvelope<VisualDirectionTemplate[]>> {
    await wait(60);
    return envelope([...getDB().directionTemplates].sort((a, b) => a.order - b.order));
  },
  async saveDirectionTemplate(
    template: VisualDirectionTemplate,
  ): Promise<ApiEnvelope<VisualDirectionTemplate>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const idx = d.directionTemplates.findIndex((t) => t.id === template.id);
        if (idx >= 0) d.directionTemplates[idx] = template;
        else d.directionTemplates.push(template);
        return template;
      }),
    );
  },
  async createDirectionTemplate(
    input: Omit<VisualDirectionTemplate, "id" | "order"> & { order?: number },
  ): Promise<ApiEnvelope<VisualDirectionTemplate>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const order = input.order ?? d.directionTemplates.length;
        const tpl: VisualDirectionTemplate = { ...input, id: uid(), order };
        d.directionTemplates.push(tpl);
        return tpl;
      }),
    );
  },
  async deleteDirectionTemplate(id: string): Promise<ApiEnvelope<{ ok: true }>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.directionTemplates = d.directionTemplates.filter((t) => t.id !== id);
        return { ok: true };
      }),
    );
  },
  async reorderDirectionTemplates(
    orderedIds: string[],
  ): Promise<ApiEnvelope<VisualDirectionTemplate[]>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const byId = new Map(d.directionTemplates.map((t) => [t.id, t]));
        orderedIds.forEach((id, idx) => {
          const t = byId.get(id);
          if (t) t.order = idx;
        });
        return [...d.directionTemplates].sort((a, b) => a.order - b.order);
      }),
    );
  },
});

Object.assign(adminApi, {
  async createType(
    input: Omit<PresentationType, "order"> & { order?: number },
  ): Promise<ApiEnvelope<PresentationType>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        if (d.presentationTypes.find((t) => t.key === input.key)) {
          throw new ApiError("CONFLICT", "المفتاح مستخدم");
        }
        const order = input.order ?? d.presentationTypes.length;
        const t: PresentationType = { ...input, order };
        d.presentationTypes.push(t);
        return t;
      }),
    );
  },
  async reorderTypes(orderedKeys: PresentationTypeKey[]): Promise<ApiEnvelope<PresentationType[]>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const byKey = new Map(d.presentationTypes.map((t) => [t.key, t]));
        orderedKeys.forEach((k, idx) => {
          const t = byKey.get(k);
          if (t) t.order = idx;
        });
        return [...d.presentationTypes].sort((a, b) => a.order - b.order);
      }),
    );
  },
});

Object.assign(adminApi, {
  async listTopups(): Promise<ApiEnvelope<TopupPackage[]>> {
    await wait(60);
    return envelope([...getDB().topups].sort((a, b) => a.order - b.order));
  },
  async createTopup(
    input: Omit<TopupPackage, "id" | "order"> & { order?: number },
  ): Promise<ApiEnvelope<TopupPackage>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const order = input.order ?? d.topups.length;
        const pkg: TopupPackage = { ...input, id: uid(), order };
        d.topups.push(pkg);
        return pkg;
      }),
    );
  },
  async reorderTopups(orderedIds: string[]): Promise<ApiEnvelope<TopupPackage[]>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const byId = new Map(d.topups.map((t) => [t.id, t]));
        orderedIds.forEach((id, idx) => {
          const t = byId.get(id);
          if (t) t.order = idx;
        });
        return [...d.topups].sort((a, b) => a.order - b.order);
      }),
    );
  },
});

Object.assign(adminApi, {
  async listReferrals(): Promise<ApiEnvelope<Referral[]>> {
    await wait(120);
    return envelope([...getDB().referrals].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
  },
  async marketingMetrics(): Promise<ApiEnvelope<MarketingMetrics>> {
    await wait(150);
    const db = getDB();
    const referrals = db.referrals;
    const converted = referrals.filter((r) => r.status === "fulfilled");
    const rewardsPaidCredits = db.ledger
      .filter((e) => e.reason === "referral_signup" || e.reason === "referral_subscription")
      .reduce((a, e) => a + Math.abs(e.amount), 0);
    const byReferrer = new Map<string, { invites: number; converted: number }>();
    referrals.forEach((r) => {
      const stat = byReferrer.get(r.referrerId) ?? { invites: 0, converted: 0 };
      stat.invites += 1;
      if (r.status === "fulfilled") stat.converted += 1;
      byReferrer.set(r.referrerId, stat);
    });
    const rewardsByUser = new Map<string, number>();
    db.ledger
      .filter((e) => e.reason === "referral_signup" || e.reason === "referral_subscription")
      .forEach((e) => {
        const current = e.userId === undefined ? 0 : (rewardsByUser.get(e.userId) ?? 0);
        rewardsByUser.set(e.userId, current + Math.abs(e.amount));
      });
    const topReferrers = Array.from(byReferrer.entries())
      .map(([userId, stat]) => {
        const u = db.users.find((x) => x.id === userId);
        return {
          userId,
          name: u?.name ?? userId.slice(-6),
          invites: stat.invites,
          converted: stat.converted,
          rewardsCredits: rewardsByUser.get(userId) ?? 0,
        };
      })
      .sort((a, b) => b.invites - a.invites || b.converted - a.converted)
      .slice(0, 5);
    return envelope({
      totalReferrals: referrals.length,
      convertedReferrals: converted.length,
      conversionRatePct:
        referrals.length === 0 ? 0 : Math.round((converted.length / referrals.length) * 1000) / 10,
      rewardsPaidCredits,
      topReferrers,
    });
  },
  async getReferralConfig(): Promise<ApiEnvelope<ReferralConfig>> {
    await wait(60);
    return envelope({ ...getDB().referralConfig });
  },
  async updateReferralConfig(patch: Partial<ReferralConfig>): Promise<ApiEnvelope<ReferralConfig>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.referralConfig = { ...d.referralConfig, ...patch };
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_referral_config",
          entityType: "referral_config",
          entityId: "global",
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: patch,
        });
        return d.referralConfig;
      }),
    );
  },
  async getAgentSettings(): Promise<ApiEnvelope<AgentSettings>> {
    await wait(60);
    return envelope({ ...getDB().agentSettings, prompts: { ...getDB().agentSettings.prompts } });
  },
  async updateAgentSettings(patch: Partial<AgentSettings>): Promise<ApiEnvelope<AgentSettings>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.agentSettings = {
          defaultModel: patch.defaultModel ?? d.agentSettings.defaultModel,
          prompts: { ...d.agentSettings.prompts, ...patch.prompts },
        };
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_agent_settings",
          entityType: "agent_settings",
          entityId: "global",
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: patch,
        });
        return { ...d.agentSettings, prompts: { ...d.agentSettings.prompts } };
      }),
    );
  },
  async listPayments(): Promise<ApiEnvelope<Payment[]>> {
    await wait(100);
    return envelope([...getDB().payments].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
  },
  async listInvoices(): Promise<ApiEnvelope<Invoice[]>> {
    await wait(100);
    return envelope([...getDB().invoices].sort((a, b) => (a.issuedAt < b.issuedAt ? 1 : -1)));
  },
  async listLedger(): Promise<ApiEnvelope<CreditLedgerEntry[]>> {
    await wait(100);
    return envelope([...getDB().ledger].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)));
  },
  async broadcastNotification(input: {
    audience: "all" | "users" | "agents";
    category: Notification["category"];
    titleText: string;
    bodyText: string;
    href?: string;
  }): Promise<ApiEnvelope<{ count: number }>> {
    await wait(180);
    return envelope(
      mutate((d) => {
        const roleFilter =
          input.audience === "all" ? null : input.audience === "users" ? "user" : "agent";
        // Deliver only to accounts whose *effective* in-app preference is on:
        // the per-user record wins, otherwise the admin-default record, and
        // only then the documented fallback.
        const targets = d.users
          .filter((u) => !roleFilter || u.role === roleFilter)
          .filter((u) => {
            const prefs =
              d.notificationPrefs[u.id] ??
              d.notificationPrefs["admin-default"] ??
              DEFAULT_NOTIFICATION_PREFS;
            return prefs.inApp;
          });
        const now = new Date().toISOString();
        targets.forEach((u) => {
          d.notifications.push({
            id: uid(),
            userId: u.id,
            createdAt: now,
            category: input.category,
            titleKey: "notif.broadcast.title",
            bodyKey: "notif.broadcast.body",
            titleText: input.titleText,
            bodyText: input.bodyText,
            href: input.href,
          });
        });
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "broadcast_notification",
          entityType: "notification",
          entityId: "broadcast",
          createdAt: now,
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: { audience: input.audience, count: targets.length },
        });
        return { count: targets.length };
      }),
    );
  },
  async getSecuritySettings(): Promise<ApiEnvelope<SecuritySettings>> {
    await wait(60);
    return envelope({ ...getDB().securitySettings });
  },
  async updateSecuritySettings(
    patch: Partial<SecuritySettings>,
  ): Promise<ApiEnvelope<SecuritySettings>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.securitySettings = { ...d.securitySettings, ...patch };
        d.audit.push({
          id: uid(),
          actorId: readSession()?.userId ?? "system",
          actorRole: "admin",
          action: "update_security_settings",
          entityType: "security_settings",
          entityId: "global",
          createdAt: new Date().toISOString(),
          ipAddress: "127.0.0.1",
          requestId: uid(),
          after: patch,
        });
        return d.securitySettings;
      }),
    );
  },
  async listMessageTemplates(): Promise<ApiEnvelope<MessageTemplate[]>> {
    await wait(60);
    return envelope([...getDB().messageTemplates]);
  },
  async saveMessageTemplate(input: MessageTemplate): Promise<ApiEnvelope<MessageTemplate>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        const idx = d.messageTemplates.findIndex((m) => m.key === input.key);
        if (idx >= 0) d.messageTemplates[idx] = input;
        else d.messageTemplates.push(input);
        return input;
      }),
    );
  },
  async deleteMessageTemplate(key: string): Promise<ApiEnvelope<{ ok: true }>> {
    await wait(120);
    return envelope(
      mutate((d) => {
        d.messageTemplates = d.messageTemplates.filter((m) => m.key !== key);
        return { ok: true };
      }),
    );
  },
});
