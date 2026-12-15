// The front door (2026-12-15), ported from margin-dashboard-app `src/SignIn.tsx`:
// sign in (password) · email me a link · set a password (required after a link) · no access.
// Gate renders IMS only for a signed-in @home-run.co user who signed in with a password; the database
// enforces the domain rule independently (RLS via public.has_access()).
import { useState } from "react";
import { useAuth, isStaffEmail, STAFF_DOMAIN, MIN_PASSWORD } from "./auth";
import { HR } from "./appStyles";

function Shell({ children }) {
  return (
    <div style={s.wrap}>
      <div style={s.card}>
        <div style={s.brand}>
          <div style={s.logo}>HR</div>
          <div style={s.title}>HomeRun IMS</div>
        </div>
        {children}
      </div>
    </div>
  );
}

const B = ({ children }) => <b style={{ color: HR.text }}>{children}</b>;

function SignInForm() {
  const { signIn, sendLink } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(null); // 'password' | 'link' | null
  const [error, setError] = useState(null);
  const [sentTo, setSentTo] = useState(null);

  async function submit(e) {
    e.preventDefault();
    setError(null);
    setBusy("password");
    const r = await signIn(email, password);
    setBusy(null);
    if (r.error) setError(r.error);
  }

  async function link() {
    setError(null);
    if (!isStaffEmail(email)) { setError(`Enter your @${STAFF_DOMAIN} email above, then click the link button.`); return; }
    setBusy("link");
    const r = await sendLink(email);
    setBusy(null);
    if (r.error) setError(r.error);
    else setSentTo(email.trim());
  }

  if (sentTo) {
    return (
      <Shell>
        <p style={s.text}>We sent a sign-in link to <B>{sentTo}</B>.</p>
        <p style={s.text}>It comes from <B>HomeRun IMS</B> and may be in your <B>Spam</B> folder.
          Open it in this browser; you will then set a password, so next time you sign in without an email.</p>
        <button type="button" style={s.link} onClick={() => { setSentTo(null); setError(null); }}>Back to sign in</button>
        <div style={s.note}>Access is limited to HomeRun staff (@{STAFF_DOMAIN}).</div>
      </Shell>
    );
  }

  return (
    <Shell>
      <p style={s.text}>Sign in with your work email. TO tool users: same email and password.</p>
      <form onSubmit={submit} style={s.form}>
        <input style={s.input} type="email" required autoComplete="username" placeholder={`you@${STAFF_DOMAIN}`}
          value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        <input style={s.input} type="password" required autoComplete="current-password" placeholder="Password"
          value={password} onChange={(e) => setPassword(e.target.value)} />
        <button style={{ ...s.primary, opacity: busy ? 0.6 : 1 }} type="submit" disabled={!!busy}>
          {busy === "password" ? "Signing in…" : "Sign in"}
        </button>
      </form>
      {error && <div style={s.error}>{error}</div>}
      <div style={s.divider}>
        <span style={s.text}>First time here, or forgot your password?</span>
        <button type="button" style={{ ...s.secondary, opacity: busy ? 0.6 : 1 }} disabled={!!busy} onClick={() => void link()}>
          {busy === "link" ? "Sending…" : "Email me a sign-in link"}
        </button>
      </div>
      <div style={s.note}>Access is limited to HomeRun staff (@{STAFF_DOMAIN}).</div>
    </Shell>
  );
}

function SetPassword() {
  const { setPassword, email, signOut } = useAuth();
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function submit(e) {
    e.preventDefault();
    if (pw.length < MIN_PASSWORD) { setError(`Password must be at least ${MIN_PASSWORD} characters.`); return; }
    if (pw !== confirm) { setError("The two passwords do not match."); return; }
    setBusy(true);
    const r = await setPassword(pw);
    setBusy(false);
    if (r.error) setError(r.error);
  }

  return (
    <Shell>
      <p style={s.text}>You are signed in as <B>{email}</B>.</p>
      <p style={s.text}>Set a password to continue. Next time you sign in with it, no email needed.</p>
      <form onSubmit={submit} style={s.form}>
        <input type="email" autoComplete="username" value={email ?? ""} readOnly hidden />
        <input style={s.input} type="password" required autoComplete="new-password" placeholder={`New password (${MIN_PASSWORD}+ characters)`}
          value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        <input style={s.input} type="password" required autoComplete="new-password" placeholder="Confirm password"
          value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <button style={{ ...s.primary, opacity: busy ? 0.6 : 1 }} type="submit" disabled={busy}>{busy ? "Saving…" : "Save password and continue"}</button>
      </form>
      {error && <div style={s.error}>{error}</div>}
      <button type="button" style={s.link} onClick={() => void signOut()}>Not you? Sign out</button>
    </Shell>
  );
}

function NoAccess() {
  const { email, signOut } = useAuth();
  return (
    <Shell>
      <p style={s.text}>You are signed in as <B>{email}</B>, but that address does not have access to IMS.</p>
      <p style={s.text}>Access is open to <B>@{STAFF_DOMAIN}</B> addresses. Sign out and use your work email.</p>
      <button style={s.primary} onClick={() => void signOut()}>Sign out</button>
    </Shell>
  );
}

export function Gate({ children }) {
  const { session, loading, needsPassword, email } = useAuth();
  // Render nothing while the stored session loads, so a signed-in user never sees the form flash on reload.
  if (loading) return null;
  if (!session) return <SignInForm />;
  if (!isStaffEmail(email)) return <NoAccess />;
  if (needsPassword) return <SetPassword />;
  return <>{children}</>;
}

// Header account control: who is signed in + Sign out. Separate from the 🔐 Admin button, which is unchanged.
// ⚠ The IMS header has overflowX:auto, which CLIPS any absolutely-positioned child that drops below its 44px
// height — the menu opened invisibly. So the menu is position:fixed, placed from the button's on-screen rect.
export function AccountMenu() {
  const { email, signOut } = useAuth();
  const [pos, setPos] = useState(null); // null = closed; else { top, right } in viewport px
  const toggle = (e) => {
    if (pos) { setPos(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setPos({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  };
  return (
    <div style={{ flexShrink: 0, marginLeft: 6 }}>
      <button type="button" title={email ? `Signed in as ${email}` : "Account"} aria-label="Account" aria-expanded={!!pos}
        onClick={toggle} style={s.acctBtn}>👤</button>
      {pos && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 999 }} onClick={() => setPos(null)} />
          <div style={{ ...s.menu, top: pos.top, right: pos.right }}>
            <div style={{ fontSize: 11, color: HR.muted }}>Signed in as</div>
            <div style={{ fontSize: 12, color: HR.text, wordBreak: "break-all" }}>{email}</div>
            <button style={{ ...s.primary, padding: "6px 10px", fontSize: 12 }} onClick={() => void signOut()}>Sign out</button>
          </div>
        </>
      )}
    </div>
  );
}

const s = {
  wrap: { minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, background: HR.bg, fontFamily: "inherit" },
  card: { width: "min(400px, 100%)", background: HR.surface, border: `1px solid ${HR.border}`, borderRadius: 12,
    padding: "28px 28px 22px", display: "flex", flexDirection: "column", gap: 14, boxShadow: "0 1px 3px rgba(0,0,0,0.06)" },
  brand: { display: "flex", alignItems: "center", gap: 12, marginBottom: 4 },
  logo: { width: 36, height: 36, background: HR.yellow, color: HR.black, borderRadius: 8, display: "flex", alignItems: "center",
    justifyContent: "center", fontWeight: 800, fontSize: 13, flexShrink: 0 },
  title: { fontSize: 18, fontWeight: 700, color: HR.text },
  text: { margin: 0, fontSize: 14, lineHeight: 1.5, color: HR.textSoft },
  form: { display: "flex", flexDirection: "column", gap: 10 },
  input: { background: HR.white, border: `1px solid ${HR.border}`, borderRadius: 8, padding: "10px 12px", color: HR.text, fontSize: 14, outline: "none" },
  // Yellow is a FILL behind black text (appStyles.js warns it fails contrast as a text colour).
  primary: { background: HR.yellow, color: HR.black, border: "none", borderRadius: 8, padding: "10px 12px", fontSize: 14, fontWeight: 700, cursor: "pointer" },
  secondary: { background: "transparent", color: HR.text, border: `1px solid ${HR.text}`, borderRadius: 8, padding: "9px 12px", fontSize: 14, fontWeight: 600, cursor: "pointer" },
  divider: { display: "flex", flexDirection: "column", gap: 8, borderTop: `1px solid ${HR.border}`, paddingTop: 14 },
  error: { fontSize: 13, lineHeight: 1.45, color: "#B91C1C", background: "#FEF2F2", borderRadius: 6, padding: "8px 10px" },
  link: { background: "none", border: "none", padding: 0, color: HR.green, textDecoration: "underline", cursor: "pointer", fontSize: 13, alignSelf: "flex-start" },
  note: { fontSize: 12, color: HR.muted, borderTop: `1px solid ${HR.border}`, paddingTop: 12, marginTop: 4 },
  acctBtn: { background: HR.white, border: `1px solid ${HR.border}`, borderRadius: 6, padding: "4px 8px", fontSize: 13, cursor: "pointer" },
  menu: { position: "fixed", zIndex: 1000, minWidth: 220, background: HR.white, border: `1px solid ${HR.border}`,
    borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 6, boxShadow: "0 8px 24px rgba(0,0,0,.15)" },
};
