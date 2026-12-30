import { describe, it, expect } from "vitest";
import { writeTargetVerified, type PublishIO } from "./invoicePublish.ts";

const STAMP = "2026-12-30T22:05:20.000Z";

// A fake Supabase: `writes` scripts each attempt's outcome; a successful write
// stores the stamp, which the read-back then returns.
function fakeIO(writes: (string | null)[], opts: { readBack?: (stored: string | null) => { value: string | null; error: string | null }; stepMs?: number } = {}) {
  let stored: string | null = "2026-12-28T22:05:18.653Z"; // the previous night's row
  let t = 0;
  const calls = { writes: 0, reads: 0, sleeps: [] as number[] };
  const io: PublishIO = {
    writeTarget: async () => {
      const err = writes[calls.writes++] ?? null;
      t += opts.stepMs ?? 9_000;
      if (!err) stored = STAMP;
      return { error: err };
    },
    readBackSyncedAt: async () => { calls.reads++; return opts.readBack ? opts.readBack(stored) : { value: stored, error: null }; },
    sleep: async (ms) => { calls.sleeps.push(ms); t += ms; },
    now: () => t,
  };
  return { io, calls };
}

describe("writeTargetVerified", () => {
  it("a normal night: one write, verified, done", async () => {
    const { io, calls } = fakeIO([null]);
    const r = await writeTargetVerified(STAMP, 0, io);
    expect(r).toMatchObject({ ok: true, attempts: 1 });
    expect(calls).toMatchObject({ writes: 1, reads: 1 });
    expect(calls.sleeps).toEqual([]);
  });

  it("2026-12-29: a statement timeout on the first write is retried and lands", async () => {
    const { io, calls } = fakeIO(["canceling statement due to statement timeout"]);
    const r = await writeTargetVerified(STAMP, 0, io);
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(2);
    expect(calls.sleeps).toEqual([5_000]);
    expect(r.errors[0]).toMatch(/statement timeout/);
  });

  it("2026-12-27: a 503 during a Postgres restart is retried", async () => {
    const { io } = fakeIO(["Could not query the database for the schema cache", "Could not query the database for the schema cache"]);
    const r = await writeTargetVerified(STAMP, 0, io);
    expect(r).toMatchObject({ ok: true, attempts: 3 });
  });

  it("gives up after the attempt cap and reports every error — never claims success", async () => {
    const { io } = fakeIO(["e1", "e2", "e3", "e4"]);
    const r = await writeTargetVerified(STAMP, 0, io);
    expect(r).toMatchObject({ ok: false, attempts: 3 });
    expect(r.errors).toHaveLength(3);
  });

  it("a write that reports success but did not land is a FAILURE (read-back mismatch)", async () => {
    const { io } = fakeIO([null, null, null], { readBack: () => ({ value: "2026-12-28T22:05:18.653Z", error: null }) });
    const r = await writeTargetVerified(STAMP, 0, io);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/≠ written/);
  });

  it("a failed read-back is a failure, not a pass", async () => {
    const { io } = fakeIO([null, null, null], { readBack: () => ({ value: null, error: "timeout" }) });
    expect((await writeTargetVerified(STAMP, 0, io)).ok).toBe(false);
  });

  it("does not start an attempt that could outrun the 150s wall clock", async () => {
    // Each write burns the full 60s statement timeout. Attempt 2 starts at 65s
    // (inside the 75s budget) and ends by 125s; attempt 3 would start at 135s and
    // is refused — the next slot retries instead.
    const { io, calls } = fakeIO(["t1", "t2", "t3"], { stepMs: 60_000 });
    const r = await writeTargetVerified(STAMP, 0, io);
    expect(r.ok).toBe(false);
    expect(calls.writes).toBe(2);
    expect(io.now()).toBeLessThan(150_000);
  });
});
