import { describe, it, expect } from "vitest";
import { planNightDates, sliceToFetch, advance, type DateProgress } from "./invoiceCursor.ts";

const at = (iso: string) => Date.parse(iso);
const progress = (over: Partial<DateProgress> = {}): DateProgress => ({
  date: "2026-07-29",
  ids: ["a", "b", "c", "d", "e"],
  total: 5,
  offset: 0,
  retryIds: [],
  round: 0,
  ...over,
});

describe("planNightDates", () => {
  // The overnight window runs 19:05-22:20 UTC, i.e. 00:35-03:50 IST the next IST
  // day. The settled day is therefore "yesterday IST".
  it("pulls yesterday IST", () => {
    expect(planNightDates(at("2026-07-29T19:20:00Z"), 3)[0]).toBe("2026-07-29");
  });

  // An invoice counted as `sent` can be voided the next day, leaving us over-counted.
  // A FIXED lag re-fetches every day exactly once, which is uniform coverage without
  // needing a rotation: day D is pulled fresh on D+1 and rechecked on D+4.
  it("also re-fetches the day N days back, to catch late voids", () => {
    expect(planNightDates(at("2026-07-29T19:20:00Z"), 3)).toEqual(["2026-07-29", "2026-07-26"]);
  });

  it("gives every slot in the overnight window the same plan", () => {
    expect(planNightDates(at("2026-07-29T22:20:00Z"), 3))
      .toEqual(planNightDates(at("2026-07-29T19:05:00Z"), 3));
  });

  it("puts the fresh day first so it lands even if the night is cut short", () => {
    // Ordering is load-bearing: yesterday's data is what the model needs tonight,
    // the void recheck is a correction that can safely wait a day.
    expect(planNightDates(at("2026-07-29T19:20:00Z"), 3)[0]).toBe("2026-07-29");
  });

  it("omits the recheck when the lag is zero", () => {
    expect(planNightDates(at("2026-07-29T19:20:00Z"), 0)).toEqual(["2026-07-29"]);
  });
});

describe("sliceToFetch", () => {
  it("takes the first chunk at offset zero", () => {
    expect(sliceToFetch(progress(), 2)).toEqual(["a", "b"]);
  });

  it("takes only what remains near the end", () => {
    expect(sliceToFetch(progress({ offset: 4 }), 2)).toEqual(["e"]);
  });

  it("returns nothing once the list is consumed", () => {
    expect(sliceToFetch(progress({ offset: 5 }), 2)).toEqual([]);
  });
});

describe("advance", () => {
  it("moves the offset forward and reports more work when ids remain", () => {
    const r = advance(progress(), 2, [], 3);
    expect(r.status).toBe("more");
    expect(r.progress.offset).toBe(2);
  });

  it("reports complete when every id was fetched and none failed", () => {
    const r = advance(progress({ offset: 3 }), 2, [], 3);
    expect(r.status).toBe("complete");
  });

  // 429 exhaustion is the real failure mode: 15 of 564 detail calls on 2026-07-28.
  // Those rows were silently lost while the run reported ok:true.
  it("remembers failed ids instead of losing them", () => {
    const r = advance(progress(), 2, ["a"], 3);
    expect(r.progress.retryIds).toEqual(["a"]);
    expect(r.status).toBe("more");
  });

  it("starts a retry round for the failures once the first pass ends", () => {
    const r = advance(progress({ offset: 3, retryIds: ["a"] }), 2, ["e"], 3);
    expect(r.status).toBe("more");
    expect(r.progress).toMatchObject({ ids: ["a", "e"], offset: 0, retryIds: [], round: 1 });
  });

  it("reports complete when a retry round clears the failures", () => {
    const r = advance(progress({ ids: ["a"], offset: 0, round: 1 }), 1, [], 3);
    expect(r.status).toBe("complete");
  });

  it("reports exhausted rather than looping forever on a persistent failure", () => {
    // Without this the nightly window would retry the same dead id in all 8 slots.
    const r = advance(progress({ ids: ["a"], offset: 0, round: 3 }), 1, ["a"], 3);
    expect(r.status).toBe("exhausted");
  });

  it("carries the date's total invoice count into a retry round", () => {
    // A retry round replaces `ids` with just the failures, so anything measuring loss
    // against ids.length would see "1 of 3 lost = 33%" for what is really 1 of 564.
    // The caller's tolerance check depends on this being the day's total, not the round's.
    const r = advance(progress({ ids: ["a"], total: 564, offset: 0, retryIds: ["b"] }), 1, ["a"], 3);
    expect(r.progress.total).toBe(564);
  });

  it("never reports complete while failures are outstanding", () => {
    // The whole point: a date with lost rows must not be treated as pulled, because
    // the atomic swap would then publish a short day as if it were whole.
    const r = advance(progress({ offset: 4 }), 2, ["e"], 3);
    expect(r.status).not.toBe("complete");
  });
});

import { missingRecentDates, pendingAction, shouldRetryPublish } from "./invoiceCursor.ts";

describe("missingRecentDates — the self-healing plan", () => {
  const opts = { lookbackDays: 7, max: 2, notBefore: "2026-07-01" };
  // The live state on the morning of 2026-12-30: 12-27 and 12-29 never landed.
  const stored = ["2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-28"];

  it("finds the days the stored row lacks, newest first", () => {
    expect(missingRecentDates(stored, "2026-12-30", opts)).toEqual(["2026-12-29", "2026-12-27"]);
  });

  it("tonight's real plan: 12-27 is already the D-3 recheck, so only 12-29 is added", () => {
    expect(missingRecentDates(stored, "2026-12-30", { ...opts, exclude: ["2026-12-30", "2026-12-27"] }))
      .toEqual(["2026-12-29"]);
  });

  it("never adds yesterday itself — it is not pulled yet by definition", () => {
    expect(missingRecentDates([], "2026-12-30", opts)).not.toContain("2026-12-30");
  });

  it("a healthy row adds nothing (normal nights are unchanged)", () => {
    const full = ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"];
    expect(missingRecentDates(full, "2026-12-30", opts)).toEqual([]);
  });

  it("caps the refill so a long outage spreads over several nights", () => {
    expect(missingRecentDates([], "2026-12-30", opts)).toHaveLength(2);
  });

  it("only looks back lookbackDays", () => {
    const allButOld = ["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29"];
    expect(missingRecentDates(allButOld, "2026-12-30", opts)).toEqual([]); // 12-22 and older are out of reach
  });

  it("never asks for a date before the org existed", () => {
    expect(missingRecentDates([], "2026-07-02", opts)).toEqual(["2026-07-01"]);
  });

  it("crosses month and year boundaries", () => {
    expect(missingRecentDates(["2026-12-31"], "2027-01-02", { ...opts, max: 3 })).toEqual(["2027-01-01", "2026-12-30", "2026-12-29"]);
  });
});

describe("pendingAction — a failed publish is retried by the next slot", () => {
  const now = at("2026-12-30T22:15:00Z");
  const H = 3600_000;
  it("no pending publish → normal flow", () => {
    expect(pendingAction({}, now, 20 * H)).toBe("none");
    expect(pendingAction({ publishPending: false, pendingSince: "2026-12-30T22:05:00Z" }, now, 20 * H)).toBe("none");
  });
  it("a recent pending publish is retried", () => {
    expect(pendingAction({ publishPending: true, pendingSince: "2026-12-30T22:05:00Z" }, now, 20 * H)).toBe("publish");
  });
  it("a stale pending publish is discarded, never published over a newer night", () => {
    expect(pendingAction({ publishPending: true, pendingSince: "2026-12-29T22:05:00Z" }, now, 20 * H)).toBe("discard");
  });
  it("a pending flag with no or garbage timestamp is discarded, not trusted", () => {
    expect(pendingAction({ publishPending: true }, now, 20 * H)).toBe("discard");
    expect(pendingAction({ publishPending: true, pendingSince: "not a date" }, now, 20 * H)).toBe("discard");
  });
});

describe("shouldRetryPublish", () => {
  const p = { maxAttempts: 3, startBudgetMs: 75_000 };
  it("retries while attempts and time remain", () => {
    expect(shouldRetryPublish(1, 20_000, p)).toBe(true);
    expect(shouldRetryPublish(2, 40_000, p)).toBe(true);
  });
  it("stops at the attempt cap", () => { expect(shouldRetryPublish(3, 10_000, p)).toBe(false); });
  it("stops when the next attempt would start too late for the wall clock", () => {
    expect(shouldRetryPublish(1, 80_000, p)).toBe(false);
  });
});

import { slotsLeftAfter, pickCatchUpDate, isStaleCatchUp } from "./invoiceCursor.ts";

const HOURS = [19, 20, 21, 22];
const MINS = [5, 15, 25];

describe("slotsLeftAfter", () => {
  it("counts all 12 before the window opens", () => {
    expect(slotsLeftAfter(at("2027-01-01T18:00:00Z"), HOURS, MINS)).toBe(12);
  });
  // The running slot fires at :05 and is a few seconds past it: it is not "left".
  it("excludes the slot that is running now", () => {
    expect(slotsLeftAfter(at("2027-01-01T19:05:03Z"), HOURS, MINS)).toBe(11);
  });
  it("is zero in the last slot", () => {
    expect(slotsLeftAfter(at("2027-01-01T22:25:10Z"), HOURS, MINS)).toBe(0);
  });
});

describe("pickCatchUpDate", () => {
  const base = {
    yesterday: "2027-01-01",
    exclude: ["2027-01-01", "2026-12-29"],
    lookbackDays: 7,
    notBefore: "2026-07-01",
    chunkSize: 250,
    marginSlots: 1,
  };
  const stored = (missing: string[]) => {
    const all = ["2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"];
    return all.filter((d) => !missing.includes(d));
  };

  it("does nothing when no day is missing", () => {
    expect(pickCatchUpDate({ ...base, storedDates: stored([]), slotsLeft: 10, estInvoices: 1100 }).reason).toBe("no_gaps");
  });

  // 1,100 invoices = 5 chunks, +1 margin = 6 slots.
  it("starts the newest missing day when the slots left can finish it", () => {
    const r = pickCatchUpDate({ ...base, storedDates: stored(["2026-12-31", "2026-12-27"]), slotsLeft: 6, estInvoices: 1100 });
    expect(r).toEqual({ date: "2026-12-31", reason: "ok", slotsNeeded: 6 });
  });

  // The 2026-12-31 failure: starting work that cannot finish. Now it waits a night.
  it("refuses when the slots left cannot finish it", () => {
    const r = pickCatchUpDate({ ...base, storedDates: stored(["2026-12-31"]), slotsLeft: 5, estInvoices: 1100 });
    expect(r.date).toBeNull();
    expect(r.reason).toBe("not_enough_slots");
  });

  it("never catches up a day already in tonight's plan", () => {
    const r = pickCatchUpDate({ ...base, storedDates: stored(["2026-12-29"]), slotsLeft: 12, estInvoices: 1100 });
    expect(r.reason).toBe("no_gaps");
  });

  // Unknown is not "everything missing" — that would start a pull on no evidence.
  it("refuses when the stored dates are unknown", () => {
    expect(pickCatchUpDate({ ...base, storedDates: null, slotsLeft: 12, estInvoices: 1100 }).reason).toBe("stored_dates_unknown");
  });
});

describe("isStaleCatchUp", () => {
  const SIX_H = 6 * 3600_000;
  it("keeps a catch-up from tonight", () => {
    expect(isStaleCatchUp({ kind: "gap", startedAt: "2027-01-01T21:45:00Z" }, at("2027-01-01T22:25:00Z"), SIX_H)).toBe(false);
  });
  it("drops a catch-up left over from last night", () => {
    expect(isStaleCatchUp({ kind: "gap", startedAt: "2027-01-01T22:15:00Z" }, at("2027-01-02T19:05:00Z"), SIX_H)).toBe(true);
  });
  it("drops a catch-up with no start stamp", () => {
    expect(isStaleCatchUp({ kind: "gap" }, at("2027-01-02T19:05:00Z"), SIX_H)).toBe(true);
  });
  // A base pull carrying over is tonight's own yesterday: never discard it here.
  it("never drops a base pull", () => {
    expect(isStaleCatchUp({ kind: "base", startedAt: "2027-01-01T19:05:00Z" }, at("2027-01-02T19:05:00Z"), SIX_H)).toBe(false);
    expect(isStaleCatchUp({}, at("2027-01-02T19:05:00Z"), SIX_H)).toBe(false);
  });
});
