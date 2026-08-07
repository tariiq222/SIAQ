// Test-only helper: resets the in-memory mock store back to its seeded
// baseline. SIAQ-local adaptation of the original `src/test/helpers.tsx`,
// stripped of the React/React-Query providers this snapshot does not ship.

import { resetDB } from "@/services/mocks/store";

/** Resets the mock store back to its seeded baseline. Call from beforeEach. */
export function resetMockState() {
  resetDB();
  if (typeof window !== "undefined") window.localStorage.clear();
}
