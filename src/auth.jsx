/* eslint-disable react-refresh/only-export-components -- context module: provider + hook + the shared email rule */
// Staff sign-in (2026-12-15). Ported from margin-dashboard-app `src/auth.tsx` (owner's playbook,
// ~/Downloads/dashboard-auth-playbook.md). Design: docs/superpowers/specs/2026-12-15-ims-staff-signin-design.md.
//
// The DATABASE enforces access: RLS on team_data / params / overrides allows only a signed-in user for whom
// public.has_access() is true (confirmed @home-run.co email). Everything here is the front door only; the domain
// check below just saves people an email that would get them nothing.
//
// Two ways in:
//   • email + password (everyday; TO tool users already have one);
//   • "Email me a sign-in link" (first time, forgotten password).
// A session that came from a link MUST set a password before seeing IMS (needsPassword), so later sign-ins cost
// no email. Accounts are shared with the TO tool (same Supabase project) — a new account here does NOT get TO
// access: create-to requires app_metadata.to_access.
import { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "./supabase";

export const STAFF_DOMAIN = "home-run.co";
export const MIN_PASSWORD = 8; // matches the project's password_min_length (Auth settings)

// Same rule as public.has_access(): exactly one '@', domain exactly home-run.co, case-insensitive.
export function isStaffEmail(email) {
  if (!email || typeof email !== "string") return false;
  const parts = email.trim().toLowerCase().split("@");
  return parts.length === 2 && parts[0] !== "" && parts[1] === STAFF_DOMAIN;
}

// How this session was signed in, from the access token's `amr` claim ('password', 'otp' for an email link,
// 'recovery', …). A refresh keeps the original method, so a link session stays a link session until the user
// signs in again with a password.
export function signedInWithPassword(session) {
  if (!session?.access_token) return false;
  try {
    const b64 = session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(b64));
    return (claims.amr ?? []).some((a) => a.method === "password");
  } catch {
    return false; // unreadable token: ask for a password rather than skip it
  }
}

// Supabase's wording is terse and a little alarming; say what to do instead.
export function friendly(msg) {
  const m = (msg || "").toLowerCase();
  if (m.includes("invalid login credentials"))
    return 'Email or password is wrong. First time here, or never set a password? Use "Email me a sign-in link" below.';
  if (m.includes("email not confirmed"))
    return 'This email is not confirmed yet. Use "Email me a sign-in link" below.';
  if (m.includes("only request this after") || m.includes("security purposes"))
    return "A link was sent a moment ago. Check your inbox and spam, or wait a minute and try again.";
  if (m.includes("rate limit") || m.includes("too many"))
    return "Too many emails sent in the last hour. Please try again in a little while.";
  if (m.includes("same as the old") || m.includes("different from the old"))
    return "Choose a password different from your previous one.";
  if (m.includes("weak") || m.includes("at least"))
    return `Password must be at least ${MIN_PASSWORD} characters.`;
  if (m.includes("only @home-run.co"))
    return `Only @${STAFF_DOMAIN} email addresses can sign up.`;
  return msg;
}

const Ctx = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      setSession(data.session ?? null);
      setLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s ?? null);
      setLoading(false);
    });
    return () => { cancelled = true; data.subscription.unsubscribe(); };
  }, []);

  const email = session?.user?.email ?? null;

  const value = {
    session,
    email,
    loading,
    needsPassword: !!session && !signedInWithPassword(session),
    signIn: async (e, password) => {
      const { error } = await supabase.auth.signInWithPassword({ email: e.trim(), password });
      return { error: error ? friendly(error.message) : null };
    },
    sendLink: async (e) => {
      if (!isStaffEmail(e)) return { error: `Use your @${STAFF_DOMAIN} email.` };
      // shouldCreateUser: a first-timer gets an account from the same link; nobody has to pick "sign up".
      // emailRedirectTo must be in Auth → URL Configuration → Redirect URLs, or Supabase falls back to site_url
      // (which is not IMS).
      const { error } = await supabase.auth.signInWithOtp({
        email: e.trim(),
        options: { emailRedirectTo: window.location.origin, shouldCreateUser: true },
      });
      return { error: error ? friendly(error.message) : null };
    },
    setPassword: async (password) => {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return { error: friendly(error.message) };
      // Sign in again with the new password: the new session's amr says 'password', which clears needsPassword
      // (no flag to store), and proves the password works before IMS opens.
      if (!email) return { error: "Signed out unexpectedly. Please sign in again." };
      const r = await supabase.auth.signInWithPassword({ email, password });
      return { error: r.error ? friendly(r.error.message) : null };
    },
    signOut: async () => {
      await supabase.auth.signOut();
      // A full reload, not a re-render: it empties every in-memory copy of IMS data at once, so the next person
      // on this browser starts from nothing.
      window.location.replace(window.location.origin);
    },
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside AuthProvider");
  return v;
}
