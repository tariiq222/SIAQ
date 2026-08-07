// Runtime wiring for the mock-only snapshot. The original project resolves
// each slice to either the in-memory mock or a real HTTP adapter; this
// snapshot ships only the mock layer, so every slice is the mock directly.
// The type annotations come from the same registry the real project uses,
// keeping the export surface interchangeable.

import * as mocks from "./mocks/api";
import { ApiError } from "./contracts/errors";
import type { AccountApi, AdminApi, AuthApi, BillingApi, CreditsApi, IdentityApi, NotificationApi, PresentationApi, TicketApi, VersionApi } from "./registry";

export const authApi = mocks.authApi as AuthApi;
export const accountApi = mocks.accountApi as AccountApi;
export const adminApi = mocks.adminApi as AdminApi;
export const billingApi = mocks.billingApi as BillingApi;
export const creditsApi = mocks.creditsApi as CreditsApi;
export const identityApi = mocks.identityApi as IdentityApi;
export const notificationApi = mocks.notificationApi as NotificationApi;
export const presentationApi = mocks.presentationApi as PresentationApi;
export const ticketApi = mocks.ticketApi as TicketApi;
export const versionApi = mocks.versionApi as VersionApi;

export const mockAuthApi = authApi;
export const mockAccountApi = accountApi;
export const mockAdminApi = adminApi;
export const mockBillingApi = billingApi;
export const mockCreditsApi = creditsApi;
export const mockIdentityApi = identityApi;
export const mockNotificationsApi = notificationApi;
export const mockPresentationApi = presentationApi;
export const mockTicketApi = ticketApi;
export const mockVersionApi = versionApi;

export { ApiError };
export * from "./contracts/types";
