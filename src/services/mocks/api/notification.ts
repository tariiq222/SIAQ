import type {
  ApiEnvelope,
  Notification,
  NotificationPreferences,
} from "@/services/contracts/types";
import { getDB, mutate } from "./../store";
import { envelope, wait } from "./../latency";

export const notificationApi = {
  async list(userId: string): Promise<ApiEnvelope<Notification[]>> {
    await wait(80);
    return envelope(getDB().notifications.filter((n) => n.userId === userId));
  },
  async markRead(id: string) {
    await wait(60);
    mutate((d) => {
      const n = d.notifications.find((x) => x.id === id);
      if (n) n.readAt = new Date().toISOString();
    });
    return envelope({ ok: true });
  },
  async markAllRead(userId: string) {
    await wait(80);
    mutate((d) =>
      d.notifications.forEach((n) => {
        if (n.userId === userId && !n.readAt) n.readAt = new Date().toISOString();
      }),
    );
    return envelope({ ok: true });
  },
  async preferences(userId: string): Promise<ApiEnvelope<NotificationPreferences>> {
    await wait(60);
    const db = getDB();
    const prefs = db.notificationPrefs[userId] ?? {
      inApp: true,
      email: true,
      subscriptionLeadDays: 7,
      monthlyLeadDays: 3,
      topupLeadDays: 14,
    };
    return envelope(prefs);
  },
  async updatePreferences(
    userId: string,
    patch: Partial<NotificationPreferences>,
  ): Promise<ApiEnvelope<NotificationPreferences>> {
    await wait(80);
    return envelope(
      mutate((d) => {
        const current = d.notificationPrefs[userId] ?? {
          inApp: true,
          email: true,
          subscriptionLeadDays: 7,
          monthlyLeadDays: 3,
          topupLeadDays: 14,
        };
        const next = { ...current, ...patch };
        d.notificationPrefs[userId] = next;
        return next;
      }),
    );
  },
};
