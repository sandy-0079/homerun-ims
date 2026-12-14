// AuthGate — nobody outside HomeRun sees IMS data (2026-12-14 lockdown).
//
// Uses the SAME Supabase accounts as the TO tool (same project), so anyone with a
// TO login can open IMS. The real enforcement is the database rule (only signed-in
// @home-run.co users may read/write team_data, params, overrides); this screen just
// makes sure the browser has a session before App mounts and starts reading.
import { useEffect, useState } from "react";
import { supabase } from "./supabase";

const ALLOWED_DOMAIN = "@home-run.co";
export const isAllowedEmail = (email) =>
  typeof email === "string" && email.trim().toLowerCase().endsWith(ALLOWED_DOMAIN);

const box = { minHeight: "100vh", display: "grid", placeItems: "center", background: "#F8FAFC", fontFamily: "system-ui, sans-serif" };
const card = { background: "#fff", border: "1px solid #E2E8F0", borderRadius: 12, padding: 32, width: 340 };
const inp = { width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #CBD5E1", borderRadius: 8, fontSize: 14 };
const btn = { width: "100%", marginTop: 16, padding: "10px 12px", border: 0, borderRadius: 8, background: "#0F172A", color: "#fff", fontSize: 14, cursor: "pointer" };

function Login() {
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr("");
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: pw });
    if (error) setErr(error.message);
    setBusy(false);
  };
  const onKey = (e) => e.key === "Enter" && submit();
  return (
    <div style={box}>
      <div style={card}>
        <div style={{ fontWeight: 700, fontSize: 18 }}>HomeRun IMS</div>
        <div style={{ fontSize: 12, color: "#64748B", margin: "6px 0 20px" }}>Sign in with your TO tool login</div>
        <input type="email" placeholder="you@home-run.co" value={email} autoFocus
          onChange={(e) => setEmail(e.target.value)} onKeyDown={onKey} style={inp} />
        <input type="password" placeholder="Password" value={pw}
          onChange={(e) => setPw(e.target.value)} onKeyDown={onKey} style={{ ...inp, marginTop: 10 }} />
        {err && <div style={{ color: "#B91C1C", fontSize: 12, marginTop: 8 }}>{err}</div>}
        <button onClick={submit} disabled={busy} style={{ ...btn, opacity: busy ? 0.6 : 1 }}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </div>
    </div>
  );
}

export default function AuthGate({ children }) {
  const [session, setSession] = useState(undefined); // undefined = still checking

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (session === undefined) return <div style={box}>…</div>;
  if (!session) return <Login />;
  if (!isAllowedEmail(session.user?.email)) {
    return (
      <div style={box}>
        <div style={card}>
          <div style={{ fontWeight: 700 }}>Not authorised</div>
          <div style={{ fontSize: 13, color: "#64748B", margin: "8px 0 0" }}>IMS is limited to {ALLOWED_DOMAIN} accounts.</div>
          <button style={btn} onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </div>
    );
  }
  return children;
}
