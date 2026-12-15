import { describe, it, expect, vi } from "vitest";
vi.mock("./supabase", () => ({ supabase: { auth: {} } }));
import { isStaffEmail, signedInWithPassword, friendly } from "./auth.jsx";

// Builds a session whose access token carries the given amr methods (signature irrelevant: never verified client-side).
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sessionWith = (...methods) => ({ access_token: `${b64url({ alg: "HS256" })}.${b64url({ amr: methods.map((method) => ({ method })) })}.sig` });

describe("isStaffEmail — mirrors public.has_access()", () => {
  it("accepts staff, case- and space-insensitive", () => {
    expect(isStaffEmail("ops@home-run.co")).toBe(true);
    expect(isStaffEmail("  Ops@Home-Run.CO ")).toBe(true);
  });
  it("refuses outsiders, look-alikes and junk", () => {
    for (const e of ["x@gmail.com", "x@home-run.co.evil.com", "x@evil.home-run.co", "x@nothome-run.co",
                     "a@b@home-run.co", "@home-run.co", "", null, undefined, 42]) {
      expect(isStaffEmail(e)).toBe(false);
    }
  });
});

describe("signedInWithPassword — the required password-set step", () => {
  it("password session passes", () => expect(signedInWithPassword(sessionWith("password"))).toBe(true));
  it("email-link sessions must set a password", () => {
    expect(signedInWithPassword(sessionWith("otp"))).toBe(false);
    expect(signedInWithPassword(sessionWith("recovery"))).toBe(false);
  });
  it("unreadable or missing token asks for a password rather than skipping it", () => {
    expect(signedInWithPassword({ access_token: "garbage" })).toBe(false);
    expect(signedInWithPassword(null)).toBe(false);
  });
});

describe("friendly", () => {
  it("turns Supabase errors into next steps", () => {
    expect(friendly("Invalid login credentials")).toMatch(/Email me a sign-in link/);
    expect(friendly("For security purposes, you can only request this after 42 seconds.")).toMatch(/wait a minute/);
    expect(friendly("Only @home-run.co email addresses can sign up.")).toMatch(/Only @home-run.co/);
    expect(friendly("something else")).toBe("something else");
  });
});
