// The thread panel: one question and its answer, the follow-ups asked under it, and the tangents
// that branched off it. Mark any part of an answer to go off on a tangent from just that part; the
// breadcrumb at the top is the way back.
import { useEffect, useRef } from "react";
import { Markable, DoubtBody, QuestionBox, clip } from "./Markable.jsx";
import { SpeakButton } from "./Voice.jsx";

const label = (d) => (d.anchor?.quote ? `“${clip(d.anchor.quote, 36)}”` : clip(d.question, 40));

// id: the doubt shown · onNavigate(id): show another one · describe(source) → { title, open?() } for
// the text a thread started on · marker: marker mode · quiet: marks rest faintly (see Markable)
export function Thread({ api, id, onNavigate, onClose, describe, marker = false, quiet = false }) {
  const panel = useRef(null);
  const d = api.byId.get(id);
  const trail = api.pathTo(id);
  useEffect(() => { panel.current?.scrollTo({ top: 0 }); }, [id]);
  useEffect(() => {
    const esc = (e) => { if (e.key === "Escape" && !e.target.closest?.("form")) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  if (!d) return null;

  const kids = api.childrenOf(d.id);
  const follow = kids.filter((k) => k.kind === "followup");
  const root = trail[0];
  const src = root?.source ? describe?.(root.source) : null;
  const tangents = (x) => api.childrenOf(x.id).filter((k) => k.kind === "branch");
  const go = (x) => onNavigate(x.id);

  return (
    <aside className="cta-thread" ref={panel} aria-label="thread">
      <div className="cta-thread-top">
        <nav className="cta-crumbs" aria-label="how you got here">
          {src && <button type="button" className="cta-crumb src" onClick={() => src.open?.(root.id)} disabled={!src.open} title="back to the text">{clip(src.title, 40)}</button>}
          {!src && root?.kind === "chat" && <span className="cta-crumb src">asked directly</span>}
          {trail.map((x) => (
            <span key={x.id} className="cta-crumb-step">
              <span aria-hidden="true">›</span>
              <button type="button" className={`cta-crumb ${x.id === d.id ? "on" : ""}`} aria-current={x.id === d.id ? "step" : undefined}
                      onClick={() => go(x)} title={x.question}>
                {x.kind === "followup" ? "follow-up" : label(x)}
              </button>
            </span>
          ))}
        </nav>
        <button type="button" className="cta-mini cta-close" onClick={onClose} aria-label="close the thread">✕</button>
      </div>

      <article className="cta-step">
        {d.anchor?.quote && <p className="cta-ask-quote">{d.kind === "branch" ? "tangent on" : "on"} “{clip(d.anchor.quote, 200)}”</p>}
        <p className="cta-q"><b>you asked</b> {d.question}</p>
        <Markable text={d.answer} marks={tangents(d)} target={{ parent: d.id }} api={api} marker={marker} quiet={quiet} onOpen={go} className="cta-answer-text" />
        <div className="cta-actions">
          <SpeakButton text={d.answer} />
          <button type="button" className={`cta-mini ${d.status === "resolved" ? "on" : ""}`}
                  onClick={() => api.setStatus(d.id, d.status === "resolved" ? "open" : "resolved")}>
            {d.status === "resolved" ? "✓ got it" : "○ mark got it"}
          </button>
          <button type="button" className="cta-mini" onClick={() => {
            if (!confirm(kids.length ? "Delete this and everything under it?" : "Delete this?")) return;
            const up = trail.at(-2);
            api.remove(d.id);
            up ? onNavigate(up.id) : onClose();
          }}>delete</button>
        </div>
        <p className="cta-hint">Mark any part of the answer (highlight it, or hold and draw) to go off on a tangent from just that part.</p>
      </article>

      {follow.map((f) => (
        <article key={f.id} className="cta-step cta-follow">
          <p className="cta-q"><b>then</b> {f.question}</p>
          <Markable text={f.answer} marks={tangents(f)} target={{ parent: f.id }} api={api} marker={marker} quiet={quiet} onOpen={go} className="cta-answer-text" />
          <div className="cta-actions">
            <SpeakButton text={f.answer} />
            {tangents(f).length > 0 && <button type="button" className="cta-mini" onClick={() => go(f)}>open</button>}
            <button type="button" className="cta-mini" onClick={() => { if (confirm("Delete this follow-up?")) api.remove(f.id); }}>delete</button>
          </div>
        </article>
      ))}

      <QuestionBox key={d.id} api={api} body={{ parent: d.id }} placeholder="ask a follow-up… (enter to send)" />

      {kids.some((k) => k.kind === "branch") && (
        <div className="cta-tangents">
          <p className="cta-h">tangents from here</p>
          <ul>
            {[d, ...follow].flatMap(tangents).map((t) => (
              <li key={t.id}><button type="button" className="cta-jump" onClick={() => go(t)}><span className="cta-quote">“{clip(t.anchor?.quote, 60)}”</span> {clip(t.question, 80)} →</button></li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}

// Every note doubt and chat question, grouped by the text it was asked on, newest activity first.
export function AllDoubts({ api, describe, onOpenThread }) {
  if (api.state === null) return <p className="cta-empty" role="status">loading your doubts…</p>;
  if (api.state === "error") return <p className="cta-empty" role="alert">couldn't load your doubts. try again in a moment.</p>;
  const roots = api.list.filter((d) => d.kind === "note" || d.kind === "chat");
  const groups = new Map();
  for (const d of roots) {
    const k = d.kind === "chat" ? "" : d.source;
    (groups.get(k) ?? groups.set(k, []).get(k)).push(d);
  }
  const sorted = [...groups.entries()].sort((a, b) => String(b[1].at(-1).created_at).localeCompare(String(a[1].at(-1).created_at)));
  if (!sorted.length) return <p className="cta-empty">no doubts yet. mark a part you don't get, and ask.</p>;
  return sorted.map(([source, ds]) => {
    const info = source ? describe?.(source) : { title: "asked directly" };
    return (
      <section key={source || "chat"} className="cta-group">
        <h3 className="cta-h">{info?.title ?? source}</h3>
        <ol className="cta-list wide">
          {ds.map((d, i) => (
            <li key={d.id} className={d.status === "resolved" ? "res" : ""}>
              {d.anchor && (
                <button type="button" className="cta-jump" disabled={!info?.open} onClick={() => info.open(d.id)}>
                  <span className="cta-n">{i + 1}</span>
                  <span className="cta-quote">“{d.anchor.quote}”</span>
                  {info?.open && <span className="cta-go-text">open in text →</span>}
                </button>
              )}
              <DoubtBody d={d} api={api} onOpen={(x) => onOpenThread(x.id)} />
            </li>
          ))}
        </ol>
      </section>
    );
  });
}
