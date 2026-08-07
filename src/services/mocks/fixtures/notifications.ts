import type { Notification, NotificationPreferences } from "@/services/contracts/types";
import { days, hours } from "./helpers";

export const seedNotificationPrefs: Record<string, NotificationPreferences> = {
  "user-free": {
    inApp: true,
    email: false,
    subscriptionLeadDays: 7,
    monthlyLeadDays: 3,
    topupLeadDays: 14,
  },
  "user-paid": {
    inApp: true,
    email: true,
    subscriptionLeadDays: 7,
    monthlyLeadDays: 3,
    topupLeadDays: 14,
  },
};

export const seedNotifications: Notification[] = [
  {
    id: "n-1",
    userId: "user-paid",
    createdAt: hours(-2),
    category: "monthly_credits_expiring",
    titleKey: "notif.monthly.title",
    bodyKey: "notif.monthly.body",
    bodyArgs: { days: 20 },
    href: "/app/wallet",
  },
  {
    id: "n-2",
    userId: "user-paid",
    createdAt: days(-1),
    category: "generation_ready",
    titleKey: "notif.generation.title",
    bodyKey: "notif.generation.body",
    href: "/app/presentations",
  },
  {
    id: "n-3",
    userId: "user-paid",
    createdAt: days(-3),
    category: "ticket_reply",
    titleKey: "notif.ticket.title",
    bodyKey: "notif.ticket.body",
    href: "/app/support",
  },
  {
    id: "n-4",
    userId: "user-free",
    createdAt: hours(-6),
    category: "system",
    titleKey: "notif.welcome.title",
    bodyKey: "notif.welcome.body",
  },
];
