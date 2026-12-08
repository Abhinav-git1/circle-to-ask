// Daily study sessions, like a chat app's sidebar: a new session every day (by your own clock),
// named after what you asked. A session holds the day's questions, tangents and follow-ups, plus
// which texts you opened and marked done.
import { useEffect, useMemo, useState } from "react";
import { DoubtBody, QuestionBox, clip } from "./Markable.jsx";
import { today } from "./api.js";

const DAY = 86400000;
const dayNum = (s) => Date.parse(`${s}T00:00:00Z`) / DAY;
const ago = (day) => dayNum(today()) - dayNum(day);
const bucket = (day) => { const n = ago(day); return n <= 0 ? "today" : n === 1 ? "yesterday" : n < 7 ? "previous 7 days" : n < 30 ? "previous 30 days" : "older"; };
export const formatDay = (day) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
const timeOf = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

// current: a session id, or "today" · onPick(id | "today")
export function SessionsSidebar({ api, current, onPick, className = "" }) {
  const [editing, setEditing] = useState(null);
  const list = api.sessions;
  const hasToday = list.some((s) => s.day === today());
  const groups = [];
  for (const s of list) {
    const b = bucket(s.day);
    if (groups.at(-1)?.b !== b) groups.push({ b, items: [] });
    groups.at(-1).items.push(s);
  }
  const isOn = (s) => current === s.id || (current === "today" && s.day === today());

  return (
    <nav className={`cta-sessions ${className}`} aria-label="study sessions">
      <p className="cta-h">study sessions</p>
      {!hasToday && (
        <button type="button" className={`cta-session ${current === "today" ? "on" : ""}`} onClick={() => onPick("today")}>
          <span className="cta-session-t">today</span>
          <span className="cta-session-m">nothing yet</span>
        </button>
      )}
      {groups.map((g) => (
        <div key={g.b} className="cta-session-group">
          <p className="cta-session-b">{g.b}</p>
          {g.items.map((s) => (
            <div key={s.id} className={`cta-session ${isOn(s) ? "on" : ""}`}>
              {editing === s.id ? (
                <form className="cta-rename" onSubmit={(e) => { e.preventDefault(); api.renameSession(s.id, e.target.elements.t.value.trim()); setEditing(null); }}>
                  <input name="t" aria-label="session name" defaultValue={s.title ?? ""} autoFocus maxLength={80} placeholder={formatDay(s.day)}
                         onBlur={(e) => e.target.form.requestSubmit()} onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); }} />
                </form>
              ) : (
                <button type="button" className="cta-session-open" onClick={() => onPick(s.day === today() ? "today" : s.id)} aria-current={isOn(s) ? "page" : undefined}>
                  <span className="cta-session-t">{s.title || (s.day === today() ? "today" : formatDay(s.day))}</span>
                  <span className="cta-session-m">
                    {s.title && g.b !== "today" && g.b !== "yesterday" ? `${new Date(`${s.day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ` : ""}
                    {[s.doubts && `${s.doubts} asked`, s.opened && `${s.opened} read`, s.done && `${s.done} done`].filter(Boolean).join(" · ") || "nothing yet"}
                  </span>
                </button>
              )}
              {editing !== s.id && (
                <span className="cta-session-tools">
                  <button type="button" className="cta-icon" aria-label="rename" title="rename" onClick={() => setEditing(s.id)}>✎</button>
                  <button type="button" className="cta-icon" aria-label="delete session" title="delete"
                          onClick={() => { if (confirm(`Delete "${s.title || formatDay(s.day)}" and the questions asked in it?`)) { api.removeSession(s.id); if (isOn(s)) onPick("today"); } }}>×</button>
                </span>
              )}
            </div>
          ))}
        </div>
      ))}
    </nav>
  );
}

// One day: what you read, marked done and asked, in order, and (today) a box to ask anything.
// describe(source) → { title, open?(doubtId?) } · onOpenThread(id)
export function SessionView({ api, current, describe, onOpenThread }) {
  const session = current === "today" ? api.sessions.find((s) => s.day === today()) : api.sessions.find((s) => s.id === current);
  const day = session?.day ?? today();
  const isToday = day === today();
  const [events, setEvents] = useState([]);
  const mine = useMemo(() => api.list.filter((d) => session && d.session_id === session.id), [api.list, session]);
  const counts = session ? `${session.doubts}|${session.opened}|${session.done}` : "";
  useEffect(() => {
    if (!session) return setEvents([]);
    let live = true;
    api.sessionEvents(session.id).then((e) => live && setEvents(e), () => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, counts]);

  // Threads started (or continued) today, each shown once with how much grew from it today.
  const items = useMemo(() => {
    const ids = new Set(mine.map((d) => d.id));
    const roots = mine.filter((d) => !d.parent_id || !ids.has(d.parent_id));
    const under = (id) => mine.filter((d) => d.parent_id === id).reduce((n, d) => n + 1 + under(d.id), 0);
    const out = roots.map((d) => ({ at: d.created_at, type: "doubt", d, more: under(d.id) }));
    // Runs of "opened" in a row become one line.
    for (const e of events) {
      const last = out.at(-1);
      if (e.kind === "opened" && last?.type === "opened") last.sources.push(e.source);
      else out.push(e.kind === "opened" ? { at: e.at, type: "opened", sources: [e.source] } : { at: e.at, type: "done", source: e.source });
    }
    return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  }, [mine, events]);

  const name = (s) => describe?.(s)?.title ?? s;
  const openSrc = (s, id) => describe?.(s)?.open?.(id);

  return (
    <section className="cta-day" aria-label={`study session, ${formatDay(day)}`}>
      <header className="cta-day-h">
        <p className="cta-h">{isToday ? "today" : formatDay(day)}</p>
        <h2>{session?.title || (isToday ? "today's session" : formatDay(day))}</h2>
        {session && <p className="cta-day-m">{[`${session.doubts} asked`, `${session.opened} read`, `${session.done} done`].join(" · ")}</p>}
      </header>

      {items.length === 0 && (
        <p className="cta-empty">
          {isToday ? "nothing yet today. open a note and mark a part you don't get, or ask anything below." : "nothing was saved in this session."}
        </p>
      )}

      <ol className="cta-timeline">
        {items.map((it, i) => (
          <li key={i} className={`cta-tl-${it.type}`}>
            <span className="cta-tl-time">{timeOf(it.at)}</span>
            {it.type === "opened" && (
              <p className="cta-tl-line">read{" "}
                {it.sources.map((s, j) => (
                  <span key={s}>{j > 0 && ", "}<button type="button" className="cta-link" onClick={() => openSrc(s)} disabled={!describe?.(s)?.open}>{clip(name(s), 70)}</button></span>
                ))}
              </p>
            )}
            {it.type === "done" && (
              <p className="cta-tl-line">✓ marked done: <button type="button" className="cta-link" onClick={() => openSrc(it.source)} disabled={!describe?.(it.source)?.open}>{clip(name(it.source), 70)}</button></p>
            )}
            {it.type === "doubt" && (
              <div className="cta-tl-doubt">
                <p className="cta-tl-line">
                  {it.d.kind === "note" ? <>on <button type="button" className="cta-link" onClick={() => openSrc(it.d.source, it.d.id)} disabled={!describe?.(it.d.source)?.open}>{clip(name(it.d.source), 70)}</button>: “{clip(it.d.anchor?.quote, 80)}”</>
                    : it.d.kind === "chat" ? "asked"
                    : <>continued a thread from another day{it.d.anchor?.quote ? <>: “{clip(it.d.anchor.quote, 60)}”</> : ""}</>}
                  {it.more > 0 && <span className="cta-tl-more"> · +{it.more} more in the thread</span>}
                </p>
                <DoubtBody d={it.d} api={api} short onOpen={(x) => onOpenThread(x.id)} />
              </div>
            )}
          </li>
        ))}
      </ol>

      {isToday && (
        <div className="cta-anything">
          <p className="cta-h">ask anything</p>
          <QuestionBox api={api} body={{}} placeholder="ask anything, not tied to a note… (enter to send)" />
        </div>
      )}
    </section>
  );
}
