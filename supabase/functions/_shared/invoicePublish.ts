// The one write that matters in sync-invoices — the publish to team_data/invoice_data —
// made VERIFIED and RETRIED. Pure orchestration with injected I/O, so the failure paths
// are unit-testable (invoicePublish.test.ts) without Deno or Supabase.
//
// WHY (2026-12-30). Twice in three nights the publish never landed and the function
// reported "PUBLISHED" anyway, because supabase-js does not throw on a failed write — it
// returns { error }, and the old writeRow never looked:
//   - 2026-12-27 21:15 UTC: Postgres restarted mid-publish; the write got HTTP 503.
//   - 2026-12-29 22:05 UTC: the ~18 MB write ran past the service role's 8s statement
//     timeout (inherited from `authenticator`) and was cancelled — HTTP 500, code 57014.
// Both mornings' Min/Max ran a day short while the digest said ✅.
//
// So a publish now counts only when (1) the write returns no error AND (2) a read-back of
// payload->>syncedAt returns the exact stamp just written. Anything else is a failure,
// retried here while the invocation has time, then left to the next slot (see
// pendingAction in invoiceCursor.ts).

import { shouldRetryPublish } from "./invoiceCursor.ts";

export type PublishIO = {
  writeTarget: () => Promise<{ error: string | null }>;
  readBackSyncedAt: () => Promise<{ value: string | null; error: string | null }>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

export type PublishPolicy = {
  maxAttempts: number;    // total write attempts in this invocation
  startBudgetMs: number;  // don't START an attempt after this much elapsed time
  backoffMs: number[];    // wait before attempt 2, 3, … (last value repeats)
};

export const DEFAULT_PUBLISH_POLICY: PublishPolicy = {
  maxAttempts: 3,
  // A write can take up to the statement timeout (60s from 2026-12-30). Starting the
  // last attempt by ~75s leaves room inside the 150s wall clock.
  startBudgetMs: 75_000,
  backoffMs: [5_000, 10_000],
};

export async function writeTargetVerified(
  syncedAt: string,
  startedMs: number,
  io: PublishIO,
  policy: PublishPolicy = DEFAULT_PUBLISH_POLICY,
): Promise<{ ok: boolean; attempts: number; errors: string[] }> {
  const errors: string[] = [];
  let attempts = 0;
  for (;;) {
    attempts++;
    const w = await io.writeTarget();
    if (w.error) {
      errors.push(`write: ${w.error}`);
    } else {
      const rb = await io.readBackSyncedAt();
      if (rb.error) errors.push(`read-back: ${rb.error}`);
      else if (rb.value === syncedAt) return { ok: true, attempts, errors };
      else errors.push(`read-back: stored syncedAt ${rb.value ?? "(none)"} ≠ written ${syncedAt}`);
    }
    const wait = policy.backoffMs[Math.min(attempts - 1, policy.backoffMs.length - 1)] ?? 0;
    if (!shouldRetryPublish(attempts, io.now() - startedMs + wait, policy)) {
      return { ok: false, attempts, errors };
    }
    await io.sleep(wait);
  }
}
