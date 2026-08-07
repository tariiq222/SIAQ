import { ApiError } from "@/services/contracts/errors";
import type { TicketApi } from "@/services/registry";
import type {
  ApiEnvelope,
  Ticket,
  TicketCategoryConfig,
  TicketStatusConfig,
} from "@/services/contracts/types";
import { getDB, mutate } from "./../store";
import { envelope, uid, wait } from "./../latency";

const ticketApiBase = {
  async listStatuses(): Promise<ApiEnvelope<TicketStatusConfig[]>> {
    await wait(60);
    // Runtime status surface: full current catalog, ordered, detached.
    return envelope(
      [...getDB().ticketStatuses].sort((a, b) => a.order - b.order).map((s) => ({ ...s })),
    );
  },
  async listCategories(): Promise<ApiEnvelope<TicketCategoryConfig[]>> {
    await wait(60);
    return envelope(
      [...getDB().ticketCategories].sort((a, b) => a.order - b.order).map((c) => ({ ...c })),
    );
  },
  async listForUser(userId: string): Promise<ApiEnvelope<Ticket[]>> {
    await wait(100);
    return envelope(getDB().tickets.filter((t) => t.userId === userId));
  },
  async listAll(): Promise<ApiEnvelope<Ticket[]>> {
    await wait(100);
    return envelope(getDB().tickets);
  },
  async create(input: {
    userId: string;
    subject: string;
    description: string;
    categoryKey: string;
    presentationId?: string;
  }): Promise<ApiEnvelope<Ticket>> {
    await wait(300);
    const db = getDB();
    if (!db.ticketCategories.some((c) => c.key === input.categoryKey)) {
      throw new ApiError("VALIDATION", "تصنيف التذكرة غير معروف", {
        categoryKey: input.categoryKey,
      });
    }
    // Initial status derives from the current catalog: prefer the `new`
    // status when configured, otherwise the first non-final status by order.
    // A catalog where every status is final cannot create tickets.
    const initial = [...db.ticketStatuses]
      .filter((s) => !s.isFinal)
      .sort((a, b) => a.order - b.order)
      .find((s) => s.key === "new");
    const fallback = [...db.ticketStatuses]
      .filter((s) => !s.isFinal)
      .sort((a, b) => a.order - b.order)[0];
    const initialStatus = initial ?? fallback;
    if (!initialStatus) {
      throw new ApiError("VALIDATION", "لا توجد حالة تذكرة غير نهائية — تحقق من إعدادات الإدارة");
    }
    const t: Ticket = {
      id: uid(),
      userId: input.userId,
      subject: input.subject,
      description: input.description,
      categoryKey: input.categoryKey,
      statusKey: initialStatus.key,
      priority: "normal",
      presentationId: input.presentationId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      replies: [],
      internalNotes: [],
      attachments: [],
      escalated: false,
    };
    mutate((d) => d.tickets.push(t));
    return envelope(t);
  },
  async reply(id: string, authorId: string, message: string) {
    await wait(200);
    return envelope(
      mutate((d) => {
        const t = d.tickets.find((x) => x.id === id);
        if (!t) throw new ApiError("NOT_FOUND", "التذكرة غير موجودة");
        const author = d.users.find((u) => u.id === authorId)!;
        t.replies.push({
          id: uid(),
          authorId,
          authorRole: author.role,
          createdAt: new Date().toISOString(),
          message,
        });
        t.updatedAt = new Date().toISOString();
        return t;
      }),
    );
  },
  async setStatus(id: string, statusKey: string) {
    await wait(150);
    return envelope(
      mutate((d) => {
        const t = d.tickets.find((x) => x.id === id);
        if (!t) throw new ApiError("NOT_FOUND", "التذكرة غير موجودة");
        if (!d.ticketStatuses.some((s) => s.key === statusKey)) {
          throw new ApiError("VALIDATION", "حالة التذكرة غير معروفة", { statusKey });
        }
        t.statusKey = statusKey;
        t.updatedAt = new Date().toISOString();
        return t;
      }),
    );
  },
};
export const ticketApi = ticketApiBase as TicketApi;

Object.assign(ticketApi, {
  async get(id: string) {
    await wait(80);
    const t = getDB().tickets.find((x) => x.id === id);
    if (!t) throw new ApiError("NOT_FOUND", "التذكرة غير موجودة");
    return envelope(t);
  },
  async assign(id: string, agentId: string) {
    await wait(120);
    return envelope(
      mutate((d) => {
        const t = d.tickets.find((x) => x.id === id)!;
        t.assignedAgentId = agentId;
        t.updatedAt = new Date().toISOString();
        return t;
      }),
    );
  },
  async escalate(id: string) {
    await wait(120);
    return envelope(
      mutate((d) => {
        const t = d.tickets.find((x) => x.id === id)!;
        t.escalated = true;
        t.statusKey = "escalated";
        t.updatedAt = new Date().toISOString();
        return t;
      }),
    );
  },
  async addNote(id: string, authorId: string, message: string) {
    await wait(120);
    return envelope(
      mutate((d) => {
        const t = d.tickets.find((x) => x.id === id)!;
        t.internalNotes.push({ id: uid(), authorId, createdAt: new Date().toISOString(), message });
        return t;
      }),
    );
  },
});
