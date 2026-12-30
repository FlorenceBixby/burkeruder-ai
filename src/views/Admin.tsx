import { useRef, useState } from "react";
import { motion } from "@/lib/motion";
import CrewLinks from "@/components/CrewLinks";
import { visible, type LinkFields } from "@/lib/crew-links";

type Section = "crew" | "approved-crew" | "bottles" | "log" | "subscribers";

const SECTION_LABELS: Record<Section, string> = {
  crew: "Pending Crew",
  "approved-crew": "Approved Crew",
  bottles: "Bottles",
  log: "Captain's Log",
  subscribers: "Subscribers",
};

interface ModelHealth { tool: "bio" | "photo-check"; good: number | null; unclear: number | null; failed: number | null; }
const MODEL_NAMES = { bio: "Bio tool model", "photo-check": "Photo check model" };

// The entries that can be shown, or null when the reply holds none of what it should.
function modelNotes(body: unknown): ModelHealth[] | null {
  if (!Array.isArray(body)) return null;
  const time = (v: unknown) => v === null || typeof v === "number";
  const notes = body.filter((e): e is ModelHealth => (e?.tool === "bio" || e?.tool === "photo-check") && time(e.good) && time(e.unclear) && time(e.failed));
  return notes.length || !body.length ? notes : null;
}

type Level = "warn" | "full" | null;
interface Spend { service: "fal" | "anthropic" | "ai"; day: number; dayCap: number; dayLevel: Level; month: number; monthCap: number; monthLevel: Level; }
const SPEND_NAMES = { fal: "Uniform pictures", anthropic: "Bios", ai: "Photo checks" };
// The red that can be read in both themes, for words that warn.
const WARN = "var(--accent-text, #C0392B)";
const marked = (level: Level): React.CSSProperties => (level ? { color: WARN, fontWeight: 700 } : {});

// The counts as they can be shown, or null when the reply isn't them.
function spendCounts(body: unknown): Spend[] | null {
  const count = (v: unknown) => typeof v === "number";
  const good = (e: Spend) => Object.hasOwn(SPEND_NAMES, e?.service) && count(e.day) && count(e.dayCap) && count(e.month) && count(e.monthCap);
  return Array.isArray(body) && body.every(good) ? body as Spend[] : null;
}

// Whatever happened last decides; only a failure counts as one.
const isFailing = ({ good, unclear, failed }: ModelHealth) => failed !== null && failed > Math.max(good ?? 0, unclear ?? 0);

// A list that has just appeared or changed, and a question that has just opened or closed, ignore
// clicks this long: the second click of a double click must not press whatever is now under the pointer.
const REST_MS = 500;
const SAID_MS = 8000;

// Read only in handlers; outside the page so that lint can tell.
const now = () => Date.now();

// The start of a longer text, on one line, with anything unseen still shown.
const firstWords = (text: string) => {
  const line = text.replace(/[\r\n\t]+/g, " ");
  return visible(line.length > 80 ? `${line.slice(0, 80)}…` : line);
};

interface Removal { detail?: string; title: string; item: string; verb: string; section: Section; id: string; action: string; }

interface CrewItem extends LinkFields { id: string; name: string; role: string; bio?: string; email?: string; photo_key?: string; photo_checked?: boolean; position?: number; created_at: string; }
interface BottleItem { id: string; message: string; author?: string; approved?: number; created_at: string; }
interface LogItem { id: string; day: number; title: string; body: string; published: number; created_at: string; }
interface SubItem { id: string; name: string; email: string; confirmed: number; created_at: string; }

// A modal dialog keeps the keyboard inside it and closes on Escape. Focus starts on Cancel.
// Outside the page, so that React calls it once, when the dialog appears.
function openQuestion(dialog: HTMLDialogElement | null) {
  if (!dialog || dialog.open) return;
  dialog.showModal();
  dialog.querySelector("button")?.focus();
}

export default function AdminPage() {
  const [token, setToken] = useState("");
  const [authed, setAuthed] = useState(false);
  const [section, setSection] = useState<Section>("crew");
  const [data, setData] = useState<(CrewItem | BottleItem | LogItem | SubItem)[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");
  const [models, setModels] = useState<ModelHealth[] | null>([]);
  const [spend, setSpend] = useState<Spend[] | null>([]);

  // Counts the loads: only the newest one may change the page.
  const latest = useRef(0);
  const wanted = useRef<Section>("crew"); // the tab last asked for
  const running = useRef(false); // an action is on its way
  const shownAt = useRef(0);
  const askedAt = useRef(0);
  const restTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const readyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saidTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<(Removal & { top: boolean; ready: boolean }) | null>(null);

  const resting = () => now() - shownAt.current < REST_MS;

  function rest() {
    shownAt.current = now();
    setBusy(true);
    clearTimeout(restTimer.current);
    restTimer.current = setTimeout(() => setBusy(running.current), REST_MS + 20);
  }

  // Whether a click on an action is to be ignored. One that comes during the pause starts it again.
  function ignored() {
    if (running.current) return true;
    if (!resting()) return false;
    rest();
    return true;
  }

  function say(text: string, stays = false) {
    clearTimeout(saidTimer.current);
    setMsg(text);
    if (text && !stays) saidTimer.current = setTimeout(() => setMsg(""), SAID_MS);
  }

  const [logDay, setLogDay] = useState("");
  const [logTitle, setLogTitle] = useState("");
  const [logBody, setLogBody] = useState("");

  // `quiet` keeps the list on screen while it is fetched again, so the page doesn't jump.
  async function load(sec: Section = section, tok: string = token, quiet = false) {
    const mine = ++latest.current;
    wanted.current = sec;
    if (!quiet) setLoading(true);
    if (!authed) say("");
    try {
      const r = await fetch(`/api/admin?section=${sec}`, { headers: { Authorization: `Bearer ${tok}` }, signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new Error("Unauthorized");
      const d = await r.json() as (CrewItem | BottleItem | LogItem | SubItem)[];
      if (mine !== latest.current) return;
      setData(d);
      setAuthed(true);
      setSection(sec);
      rest();
      // The list doesn't wait for these.
      void loadModels(tok, mine);
      void loadSpend(tok, mine);
    } catch {
      if (mine === latest.current) {
        wanted.current = section;
        if (authed) rest(); // the old list is what is on screen again
        // After an action, the caller says this next to the result.
        if (!quiet) say(authed ? "The list couldn't be loaded." : "Access denied.", !authed); // at sign-in it stays
        return false;
      }
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }

  // On its own: notes that can't be loaded must not look like a refused sign-in.
  async function loadModels(tok: string, mine: number) {
    let notes: ModelHealth[] | null = null;
    try {
      const r = await fetch("/api/admin?section=models", { headers: { Authorization: `Bearer ${tok}` } });
      if (r.ok) notes = modelNotes(await r.json());
    } catch { /* not loaded */ }
    if (mine === latest.current) setModels(notes);
  }

  async function loadSpend(tok: string, mine: number) {
    let counts: Spend[] | null = null;
    try {
      const r = await fetch("/api/admin?section=spend", { headers: { Authorization: `Bearer ${tok}` } });
      if (r.ok) counts = spendCounts(await r.json());
    } catch { /* not loaded */ }
    if (mine === latest.current) setSpend(counts);
  }

  // One action at a time. The tab it came from reloads only if it is still the one wanted.
  async function send(sec: Section, payload: object, done: string, worked?: () => void) {
    running.current = true;
    setBusy(true);
    say("Working…", true);
    let said = "No answer. Check the list before you try again.";
    try {
      const r = await fetch(`/api/admin?section=${sec}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
      });
      const json = await r.json().catch(() => ({})) as { message?: string; error?: string; position?: number };
      said = json.position ? `Approved — position #${json.position}` : json.message || json.error || (r.ok ? done : "That didn't work.");
      if (r.ok) worked?.();
    } catch { /* no answer */ }
    say(said);
    if (wanted.current === sec && (await load(sec, token, true)) === false) say(`${said} The list couldn't be reloaded.`);
    running.current = false;
    setBusy(resting());
  }

  function action(sec: Section, id: string, act: string, asked?: true) {
    if (!ignored()) void send(sec, { id, action: act, asked }, "Done.");
  }

  // Everything that removes something is asked about first.
  function ask(e: React.MouseEvent, removal: Removal) {
    if (ignored()) return;
    // The question opens in the other half of the screen from the click.
    setQuestion({ ...removal, top: e.clientY > globalThis.innerHeight / 2, ready: false });
    pauseYes();
  }

  // The question's yes waits, and a click while it waits starts the wait again.
  function pauseYes() {
    askedAt.current = now();
    setQuestion((q) => q && { ...q, ready: false });
    clearTimeout(readyTimer.current);
    readyTimer.current = setTimeout(() => setQuestion((q) => q && { ...q, ready: true }), REST_MS);
  }

  function createLogEntry() {
    if (!logDay || !logTitle || !logBody || ignored()) return;
    void send("log", { day: Number(logDay), title: logTitle, body: logBody, published: true }, "Log entry created.", () => {
      setLogDay(""); setLogTitle(""); setLogBody("");
    });
  }

  const LABEL: React.CSSProperties = {
    display: "block", fontFamily: "Courier New, monospace", fontSize: "0.58rem",
    letterSpacing: "0.2em", textTransform: "uppercase", color: "#aaa", marginBottom: "5px",
  };
  const INPUT: React.CSSProperties = {
    width: "100%", padding: "9px 12px", fontFamily: "Courier New, monospace", fontSize: "0.85rem",
    background: "#111", border: "2px solid #333", color: "#F5F0E8", boxSizing: "border-box",
  };

  if (!authed) {
    return (
      <main className="captains-console" style={{ paddingTop: "65px", minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ maxWidth: "380px", width: "100%", padding: "48px 40px", background: "#0a0f1c", border: "2px solid #2a2a2a", position: "relative" }}>
          <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "3px", background: "#C0392B" }} />
          <h1 style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "1.6rem", color: "#F5F0E8", marginBottom: "24px" }}>
            Captain's Console
          </h1>
          <label style={LABEL} htmlFor="admin-token">Access Token</label>
          <input
            id="admin-token"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && load("crew", token)}
            style={INPUT}
            placeholder="••••••••"
          />
          {msg && <div role="alert" style={{ marginTop: "12px", color: "#E8695A", fontFamily: "Courier New, monospace", fontSize: "0.7rem" }}>{msg}</div>}
          <button
            onClick={() => load("crew", token)}
            disabled={loading}
            style={{ marginTop: "20px", width: "100%", padding: "12px", background: "#C0392B", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", cursor: "pointer" }}
          >
            {loading ? "Verifying…" : "→ Enter"}
          </button>
        </div>
      </main>
    );
  }

  const crewData = data as CrewItem[];
  const bottleData = data as BottleItem[];
  const logData = data as LogItem[];
  const subData = data as SubItem[];
  const failingNames = (models ?? []).filter(isFailing).map((m) => (m.tool === "bio" ? "bio tool" : "photo check"));
  // Each service once, under its worst level. The counts under the list show day or month.
  const worst = (e: Spend): Level => ([e.dayLevel, e.monthLevel].includes("full") ? "full" : e.dayLevel ?? e.monthLevel);
  const spendNames = (level: Level) => (spend ?? []).filter((e) => worst(e) === level).map((e) => SPEND_NAMES[e.service]).join(", ");
  const spendWarning = [["Limit reached", spendNames("full")], ["Close to the limit", spendNames("warn")]]
    .filter(([, names]) => names).map(([what, names]) => `${what}: ${names}.`).join(" ");
  const dim: React.CSSProperties = busy ? { opacity: 0.45, cursor: "progress" } : {};

  return (
    <main
      className="captains-console"
      // A key held down presses a button once.
      onKeyDown={(e) => { if (e.repeat && e.key === "Enter" && (e.target as HTMLElement).tagName === "BUTTON") e.preventDefault(); }}
      style={{ paddingTop: "65px", minHeight: "100vh", padding: "80px 24px 80px" }}
    >
      <div style={{ maxWidth: "900px", margin: "0 auto", overflowWrap: "anywhere" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "16px", flexWrap: "wrap", gap: "16px" }}>
          <h1 style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "2rem", color: "var(--fg)" }}>
            Captain's Console
          </h1>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {(Object.keys(SECTION_LABELS) as Section[]).map((s) => (
              <button
                key={s}
                onClick={() => { if (!running.current) say(""); void load(s); }}
                style={{
                  padding: "8px 16px", fontFamily: "Courier New, monospace", fontSize: "0.6rem",
                  letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer",
                  background: section === s ? "#C0392B" : "var(--card-bg)",
                  border: `2px solid ${section === s ? "#C0392B" : "var(--border)"}`,
                  color: section === s ? "#F5F0E8" : "var(--fg)",
                }}
              >
                {SECTION_LABELS[s]}
              </button>
            ))}
          </div>
        </div>

        {/* Always this tall, so that what appears here moves no button. */}
        <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.7rem", lineHeight: 1.6 }}>
          <div data-slot="model-warning" aria-live="polite" style={{ minHeight: "3.2em", color: WARN, fontWeight: 700 }}>
            {failingNames.length > 0 ? `Failed model check: ${failingNames.join(", ")}. See under the list.` : ""}
          </div>
          <div data-slot="spend-warning" aria-live="polite" style={{ minHeight: "3.2em", color: WARN, fontWeight: 700 }}>
            {spendWarning}
          </div>
        </div>

        {/* Always this tall, so that it moves no button. With something to say it follows the reader down the list. */}
        <div role="status" style={{ position: msg ? "sticky" : "static", top: "73px", zIndex: 5, background: msg ? "var(--bg)" : "transparent", marginBottom: "16px", fontFamily: "Courier New, monospace", fontSize: "0.7rem", lineHeight: 1.6, boxSizing: "border-box", minHeight: "calc(3.2em + 20px)", padding: "8px 12px", border: `2px solid ${msg ? "var(--seafoam)" : "transparent"}`, color: "var(--seafoam-text)" }}>
          {msg}
        </div>

        {loading && (
          <div style={{ textAlign: "center", padding: "60px", fontFamily: "Courier New, monospace", fontSize: "0.7rem", color: "var(--muted)", letterSpacing: "0.2em", textTransform: "uppercase" }}>
            Loading…
          </div>
        )}

        {/* PENDING CREW */}
        {!loading && section === "crew" && (
          <div style={{ display: "grid", gap: "16px" }}>
            {crewData.length === 0 ? (
              <div style={{ textAlign: "center", padding: "60px", fontFamily: "Courier New, monospace", fontSize: "0.8rem", color: "var(--muted)" }}>No pending crew members.</div>
            ) : crewData.map((m) => (
              <motion.div key={m.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} style={{ background: "var(--card-bg)", border: "2px solid var(--border)", padding: "24px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "16px" }}>
                  <div style={{ display: "flex", gap: "16px", alignItems: "flex-start", flex: "1 1 260px", minWidth: 0 }}>
                    {m.photo_key && (
                      <img
                        src={m.photo_key.startsWith("http") ? m.photo_key : `/api/photos/${m.photo_key.replace("crew/", "")}`}
                        alt={m.name}
                        style={{ width: "72px", height: "72px", objectFit: "cover", flexShrink: 0, border: "2px solid var(--border)" }}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "1.2rem", color: "var(--fg)" }}>{m.name}</div>
                      <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--accent-text)", marginTop: "2px" }}>{m.role}</div>
                      {m.photo_key && !m.photo_checked && <div style={{ fontSize: "0.75rem", color: "var(--accent-text)", marginTop: "6px", fontWeight: 700 }}>This photo was not checked. Look at it before you approve.</div>}
                      {m.email && <div style={{ fontSize: "0.65rem", color: "var(--muted)", marginTop: "6px", fontFamily: "Courier New, monospace" }}>{m.email}</div>}
                      <CrewLinks member={m} />
                      {m.bio && <div style={{ fontSize: "0.75rem", color: "var(--muted)", marginTop: "8px", fontFamily: "Courier New, monospace", lineHeight: 1.6, maxWidth: "480px" }}>{m.bio}</div>}
                      <div style={{ fontSize: "0.55rem", color: "var(--muted)", marginTop: "8px", fontFamily: "Courier New, monospace", letterSpacing: "0.1em" }}>{new Date(m.created_at).toLocaleString()}</div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "10px", flexShrink: 0 }}>
                    <button onClick={() => action(section, m.id, "approve")} aria-disabled={busy} style={{ padding: "8px 18px", background: "#2d6a4f", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", ...dim }}>✓ Approve</button>
                    <button onClick={(e) => ask(e, { title: "Reject this application?", item: visible(m.name), detail: [m.role, m.email].filter(Boolean).map((v) => visible(v!)).join(" · "), verb: "Reject", section, id: m.id, action: "reject" })} aria-disabled={busy} style={{ padding: "8px 18px", background: "#6a2d2d", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", ...dim }}>✕ Reject</button>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        )}

        {/* APPROVED CREW */}
        {!loading && section === "approved-crew" && (
          <div style={{ display: "grid", gap: "16px" }}>
            {crewData.length === 0 ? (
              <div style={{ textAlign: "center", padding: "60px", fontFamily: "Courier New, monospace", fontSize: "0.8rem", color: "var(--muted)" }}>No approved crew members yet.</div>
            ) : crewData.map((m) => (
              <motion.div key={m.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} style={{ background: "var(--card-bg)", border: "2px solid var(--border)", padding: "24px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "16px" }}>
                  <div style={{ display: "flex", gap: "16px", alignItems: "flex-start", flex: "1 1 260px", minWidth: 0 }}>
                    {m.photo_key && (
                      <img
                        src={m.photo_key.startsWith("http") ? m.photo_key : `/api/photos/${m.photo_key.replace("crew/", "")}`}
                        alt={m.name}
                        style={{ width: "72px", height: "72px", objectFit: "cover", flexShrink: 0, border: "2px solid var(--border)" }}
                      />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                        <div style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "1.2rem", color: "var(--fg)" }}>{m.name}</div>
                        {m.position && <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.55rem", color: "var(--muted)", letterSpacing: "0.1em" }}>#{m.position}</div>}
                      </div>
                      <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--accent-text)", marginTop: "2px" }}>{m.role}</div>
                      {m.email && <div style={{ fontSize: "0.65rem", color: "var(--muted)", marginTop: "6px", fontFamily: "Courier New, monospace" }}>{m.email}</div>}
                      {m.twitter && <div style={{ fontSize: "0.6rem", color: "var(--muted)", marginTop: "2px", fontFamily: "Courier New, monospace" }}>{m.twitter}</div>}
                    </div>
                  </div>
                  <button onClick={(e) => ask(e, { title: "Remove this crew member?", item: visible(m.name), detail: [m.role, m.email].filter(Boolean).map((v) => visible(v!)).join(" · "), verb: "Remove", section, id: m.id, action: "remove" })} aria-disabled={busy} style={{ padding: "8px 18px", background: "#6a2d2d", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", flexShrink: 0, ...dim }}>✕ Remove</button>
                </div>
              </motion.div>
            ))}
          </div>
        )}

        {/* BOTTLES */}
        {!loading && section === "bottles" && (
          <div style={{ display: "grid", gap: "16px" }}>
            {bottleData.length === 0 ? (
              <div style={{ textAlign: "center", padding: "60px", fontFamily: "Courier New, monospace", fontSize: "0.8rem", color: "var(--muted)" }}>No bottles.</div>
            ) : bottleData.map((b) => (
              <motion.div key={b.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} style={{ background: "var(--card-bg)", border: "2px solid var(--border)", padding: "24px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px" }}>
                  <div>
                    <div style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "0.95rem", color: "var(--fg)", lineHeight: 1.7 }}>{b.message}</div>
                    {b.author && <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.6rem", color: "var(--muted)", marginTop: "6px" }}>— {b.author}</div>}
                    <div style={{ fontSize: "0.55rem", color: "var(--muted)", marginTop: "6px", fontFamily: "Courier New, monospace" }}>{new Date(b.created_at).toLocaleString()}</div>
                  </div>
                  <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                    {b.approved ? (
                      <>
                        <span style={{ fontFamily: "Courier New, monospace", fontSize: "0.6rem", color: "var(--muted)", textTransform: "uppercase" }}>Published</span>
                        <button onClick={(e) => ask(e, { title: "Take this bottle down?", item: firstWords(b.message) + (b.author ? ` — ${visible(b.author)}` : ""), verb: "Take down", section, id: b.id, action: "remove" })} aria-disabled={busy} style={{ padding: "8px 18px", background: "#6a2d2d", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", ...dim }}>✕ Take down</button>
                      </>
                    ) : (
                      <>
                        <button onClick={() => action(section, b.id, "approve")} aria-disabled={busy} style={{ padding: "8px 18px", background: "#2d6a4f", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", ...dim }}>✓ Surface</button>
                        <button onClick={(e) => ask(e, { title: "Throw this bottle away?", item: firstWords(b.message) + (b.author ? ` — ${visible(b.author)}` : ""), verb: "Deep Six", section, id: b.id, action: "reject" })} aria-disabled={busy} style={{ padding: "8px 18px", background: "#6a2d2d", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", ...dim }}>✕ Deep Six</button>
                      </>
                    )}
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        )}

        {/* LOG */}
        {!loading && section === "log" && (
          <div>
            <div style={{ marginBottom: "36px", background: "var(--card-bg)", border: "2px solid var(--border)", padding: "28px", position: "relative" }}>
              <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: "3px", background: "#C0392B" }} />
              <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--muted)", marginBottom: "20px" }}>New Log Entry</div>
              <div style={{ display: "grid", gap: "16px" }}>
                <div style={{ display: "grid", gridTemplateColumns: "100px 1fr", gap: "12px" }}>
                  <div>
                    <label style={{ ...LABEL, color: "var(--muted)" }} htmlFor="log-day">Day #</label>
                    <input id="log-day" value={logDay} onChange={(e) => setLogDay(e.target.value)} style={INPUT} placeholder="42" type="number" />
                  </div>
                  <div>
                    <label style={{ ...LABEL, color: "var(--muted)" }} htmlFor="log-title">Title</label>
                    <input id="log-title" value={logTitle} onChange={(e) => setLogTitle(e.target.value)} style={INPUT} placeholder="Something interesting happened…" />
                  </div>
                </div>
                <div>
                  <label style={{ ...LABEL, color: "var(--muted)" }} htmlFor="log-body">Body</label>
                  <textarea id="log-body" value={logBody} onChange={(e) => setLogBody(e.target.value)} rows={5} style={{ ...INPUT, resize: "vertical", lineHeight: 1.7 }} placeholder="Field notes…" />
                </div>
                <button onClick={createLogEntry} aria-disabled={busy} style={{ padding: "10px 24px", background: "#C0392B", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.6rem", letterSpacing: "0.2em", textTransform: "uppercase", cursor: "pointer", alignSelf: "start", ...dim }}>
                  → Publish Entry
                </button>
              </div>
            </div>

            <div style={{ display: "grid", gap: "12px" }}>
              {logData.length === 0 ? (
                <div style={{ textAlign: "center", padding: "60px", fontFamily: "Courier New, monospace", fontSize: "0.8rem", color: "var(--muted)" }}>No log entries yet.</div>
              ) : logData.map((e) => (
                <motion.div key={e.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} style={{ background: "var(--card-bg)", border: "2px solid var(--border)", padding: "20px 24px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px" }}>
                    <div>
                      <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.6rem", color: "var(--accent-text)", letterSpacing: "0.2em", marginBottom: "4px" }}>Day {e.day} · {e.published ? "Published" : "Draft"}</div>
                      <div style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "1rem", color: "var(--fg)" }}>{e.title}</div>
                    </div>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <button onClick={() => action(section, e.id, e.published ? "unpublish" : "publish")} aria-disabled={busy} style={{ padding: "6px 14px", background: e.published ? "#2d4a6a" : "#2d6a4f", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", ...dim }}>
                        {e.published ? "Unpublish" : "Publish"}
                      </button>
                      <button onClick={(click) => ask(click, { title: "Delete this log entry?", item: `Day ${e.day} · ${visible(e.title)}`, detail: firstWords(e.body), verb: "Delete", section, id: e.id, action: "delete" })} aria-disabled={busy} style={{ padding: "6px 14px", background: "#6a2d2d", border: "none", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.55rem", letterSpacing: "0.1em", textTransform: "uppercase", cursor: "pointer", ...dim }}>
                        Delete
                      </button>
                    </div>
                  </div>
                </motion.div>
              ))}
            </div>
          </div>
        )}

        {/* SUBSCRIBERS */}
        {!loading && section === "subscribers" && (
          <div>
            <div style={{ marginBottom: "16px", fontFamily: "Courier New, monospace", fontSize: "0.65rem", color: "var(--muted)", letterSpacing: "0.1em" }}>
              {subData.filter((s) => s.confirmed).length} confirmed · {subData.filter((s) => !s.confirmed).length} pending
            </div>
            <div style={{ display: "grid", gap: "10px" }}>
              {subData.length === 0 ? (
                <div style={{ textAlign: "center", padding: "60px", fontFamily: "Courier New, monospace", fontSize: "0.8rem", color: "var(--muted)" }}>No subscribers yet.</div>
              ) : subData.map((s) => (
                <div key={s.id} style={{ background: "var(--card-bg)", border: "2px solid var(--border)", padding: "16px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div>
                    <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.85rem", color: "var(--fg)" }}>{s.name}</div>
                    <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.7rem", color: "var(--muted)" }}>{s.email}</div>
                  </div>
                  <div style={{ fontFamily: "Courier New, monospace", fontSize: "0.55rem", letterSpacing: "0.15em", textTransform: "uppercase", color: s.confirmed ? "var(--seafoam-text)" : "var(--accent-text)", padding: "4px 10px", border: `1px solid ${s.confirmed ? "var(--seafoam)" : "var(--accent)"}` }}>
                    {s.confirmed ? "✓ Confirmed" : "⏳ Pending"}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Under the lists: these arrive later, and must not move a button. */}
        <div style={{ marginTop: "24px", fontFamily: "Courier New, monospace", fontSize: "0.65rem", lineHeight: 1.8 }}>
          {!spend && <div style={{ color: "var(--muted)" }}>Spending couldn't be loaded.</div>}
          {spend?.map(({ service, day, dayCap, dayLevel, month, monthCap, monthLevel }) => (
            <div key={service} style={{ color: "var(--muted)" }}>
              {SPEND_NAMES[service]}: <span style={marked(dayLevel)}>{day} of {dayCap} today (UTC)</span>, <span style={marked(monthLevel)}>{month} of {monthCap} this month</span>
            </div>
          ))}
          {!models && <div style={{ color: "var(--muted)" }}>Model notes couldn't be loaded.</div>}
          {models?.map((note) => {
            const { tool, good, unclear, failed } = note;
            const failing = isFailing(note);
            const unsure = !failing && unclear !== null && unclear > (good ?? 0);
            return (
              <div key={tool} style={{ color: failing ? WARN : "var(--muted)", fontWeight: failing ? 700 : 400 }}>
                {MODEL_NAMES[tool]}: {failing && `failed ${new Date(failed!).toLocaleString()} · `}{unsure && `no clear answer ${new Date(unclear).toLocaleString()} · `}last good answer {good ? new Date(good).toLocaleString() : "none recorded yet"}
              </div>
            );
          })}
        </div>
      </div>

      {question && (
        <dialog
          ref={openQuestion}
          onClose={() => { rest(); setQuestion(null); }}
          onMouseDown={(e) => e.preventDefault()}
          aria-labelledby="ask-title"
          aria-describedby="ask-item"
          style={{ margin: question.top ? "16px auto auto" : "auto auto 16px", width: "calc(100% - 32px)", maxWidth: "420px", padding: "24px", background: "var(--bg)", color: "var(--fg)", border: "2px solid var(--border)", overflowWrap: "anywhere" }}
        >
          <h2 id="ask-title" style={{ fontFamily: "Georgia, serif", fontStyle: "italic", fontSize: "1.3rem" }}>{question.title}</h2>
          <p id="ask-item" style={{ marginTop: "10px", fontFamily: "Courier New, monospace", fontSize: "0.8rem", lineHeight: 1.6 }}>
            <strong>{question.item}</strong><br />
            {question.detail && <>{question.detail}<br /></>}This can't be undone.
          </p>
          <div style={{ display: "flex", justifyContent: "space-between", gap: "12px", marginTop: "20px" }}>
            <button onClick={(e) => e.currentTarget.closest("dialog")?.close()} style={{ padding: "10px 20px", background: "var(--card-bg)", border: "2px solid var(--border)", color: "var(--fg)", fontFamily: "Courier New, monospace", fontSize: "0.7rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer" }}>Cancel</button>
            <button
              aria-disabled={!question.ready}
              onClick={(e) => {
                if (now() - askedAt.current < REST_MS) return pauseYes();
                if (ignored()) return;
                const dialog = e.currentTarget.closest("dialog");
                action(question.section, question.id, question.action, true);
                dialog?.close();
              }}
              style={{ padding: "10px 20px", background: "#6a2d2d", border: "2px solid #6a2d2d", color: "#F5F0E8", fontFamily: "Courier New, monospace", fontSize: "0.7rem", letterSpacing: "0.15em", textTransform: "uppercase", cursor: "pointer", opacity: question.ready ? 1 : 0.45 }}
            >
              {question.verb}
            </button>
          </div>
        </dialog>
      )}
    </main>
  );
}
