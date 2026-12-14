import { describe, it, expect } from "vitest";
import { isAllowedEmail } from "./AuthGate.jsx";

describe("isAllowedEmail", () => {
  it("accepts home-run.co staff, case- and space-insensitive", () => {
    expect(isAllowedEmail("ops@home-run.co")).toBe(true);
    expect(isAllowedEmail("  Ops@Home-Run.CO ")).toBe(true);
  });
  it("refuses everyone else, including look-alike domains", () => {
    expect(isAllowedEmail("x@gmail.com")).toBe(false);
    expect(isAllowedEmail("x@home-run.co.evil.com")).toBe(false);
    expect(isAllowedEmail("x@nothome-run.com")).toBe(false);
    expect(isAllowedEmail(undefined)).toBe(false);
    expect(isAllowedEmail("")).toBe(false);
  });
});
