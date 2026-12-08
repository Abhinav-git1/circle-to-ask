// A block of text you can mark and ask about.
//  - Highlight: select text as usual, then press "ask about this".
//  - Marker: press and hold still for a moment (a ring fills up), then draw a circle or an underline.
//    Alt + drag, a pen/stylus, or marker mode (the `marker` prop) draw straight away.
// Each question and answer ("doubt") is drawn back onto the text with a number, shown in a tooltip
// on hover or tap, and (optionally) listed under the text.
//
// The same component marks a source text (target = { source: "your id" }) and an earlier answer
// (target = { parent: doubtId }), which is how tangents work.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { makeAnchor, reanchor, segments, snapToWords } from "../shared/anchor.js";
import { MicButton } from "./Voice.jsx";

const HOLD_MS = 300; // how long to hold still before the cursor turns into a marker
const MOVE_PX = 6; // moving further than this first means "normal text selection"
const NUMS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
export const num = (i) => NUMS[i] ?? `(${i + 1})`;
const INTENTS = [
  ["explain", "explain this"],
  ["deeper", "go deeper"],
  ["simpler", "say it simpler"],
  ["wrong", "seems wrong?"],
];
const DEFAULT_INTENT = { circle: "explain", underline: "deeper", highlight: "explain" };
// A delete button that asks "sure?" right where it is, instead of the browser's dialog at the top of
// the window. The first press shows "yes, delete" and "keep"; it goes back after a few seconds.
export function ConfirmButton({ ask = "delete?", onConfirm, className = "cta-mini", label = "delete", ...rest }) {
  const [armed, setArmed] = useState(false);
  const yes = useRef(null);
  useEffect(() => {
    if (!armed) return;
    yes.current?.focus();
    const t = setTimeout(() => setArmed(false), 6000);
    return () => clearTimeout(t);
  }, [armed]);
  if (!armed) return <button type="button" className={className} {...rest} onClick={(e) => { e.stopPropagation(); setArmed(true); }}>{label}</button>;
  return (
    <span className="cta-confirm" role="group" aria-label={ask} onClick={(e) => e.stopPropagation()}>
      <span>{ask}</span>
      <button type="button" ref={yes} className="cta-mini cta-danger" onClick={() => { setArmed(false); onConfirm(); }}>yes, delete</button>
      <button type="button" className="cta-mini" onClick={() => setArmed(false)} onKeyDown={(e) => e.key === "Escape" && setArmed(false)}>keep</button>
    </span>
  );
}

export const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s ?? "");

// Geometry helpers. Everything is measured relative to the component's wrapper element.
const rel = (r, o) => ({ x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height });
const union = (rs) => {
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
};
function inside([px, py], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
const path = (pts) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
// A hand-drawn-looking line under each line of marked text (seeded so it doesn't jitter on redraw).
function underlinePath(rects, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 9301 + 49297) % 233280) / 233280 - 0.5) * 2;
  return rects.map((r) => {
    const y = r.y + r.h + 1.5, steps = Math.max(2, Math.round(r.w / 18));
    return path(Array.from({ length: steps + 1 }, (_, i) => [r.x + (r.w * i) / steps, y + rnd() * 1.2]));
  }).join(" ");
}
// Character offset of a DOM position inside the text.
function offsetIn(root, node, offset) {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, offset);
  return r.toString().length;
}
// Every word of the text with its on-screen box and character range.
function wordBoxes(root, origin) {
  const out = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let base = 0;
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    for (const m of n.data.matchAll(/\S+/g)) {
      const r = document.createRange();
      r.setStart(n, m.index);
      r.setEnd(n, m.index + m[0].length);
      const b = r.getBoundingClientRect();
      if (b.width) out.push({ start: base + m.index, end: base + m.index + m[0].length, ...rel(b, origin) });
    }
    base += n.data.length;
  }
  return out;
}
// What a stroke was: a loop (circle) or a flat line (underline). Returns the words it marks.
function readStroke(pts, words) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  if (box.w < 12 && box.h < 12) return null;
  const [sx, sy] = pts[0], [ex, ey] = pts.at(-1);
  const closed = Math.hypot(ex - sx, ey - sy) < Math.max(28, 0.4 * Math.max(box.w, box.h));
  const flat = box.h < 22 || box.h < box.w * 0.18;
  if (flat && !(closed && box.h > 14)) {
    const y = ys.reduce((a, b) => a + b, 0) / ys.length;
    const hit = words.filter((w) => w.x + w.w / 2 >= box.x - 4 && w.x + w.w / 2 <= box.x + box.w + 4 && y >= w.y + w.h * 0.45 && y <= w.y + w.h + 14);
    return hit.length ? { gesture: "underline", words: hit } : null;
  }
  const hit = words.filter((w) => inside([w.x + w.w / 2, w.y + w.h / 2], pts));
  return hit.length ? { gesture: "circle", words: hit } : null;
}

// text: what's shown and marked · marks: the doubts drawn on it (in order) · target: where new ones go
// onOpen(doubt): open a doubt's thread (tangents, follow-ups) · list: show "my doubts on this" under it
// focus: { id } to scroll to and light up · marker: every press draws
// label: shown before the text (like "in the chain:") without being part of what's marked
// quiet: marks rest as a faint dotted underline with a small dot. One shows in full while the mouse rests
//        on it, when it's tapped or jumped to, and for a moment after it's made. A tap on the text shows all.
export function Markable({ text, marks = [], target, api, marker = false, focus = null, onOpen, list = false, className = "", listLabel = "my doubts on this", label, quiet = false }) {
  const wrap = useRef(null);
  const textEl = useRef(null);
  const press = useRef(null);
  const hideTimer = useRef(null);
  const [ink, setInk] = useState(null); // live stroke while drawing
  const [hold, setHold] = useState(null); // where the "hold to draw" ring is filling
  const [drawing, setDrawing] = useState(false);
  const [draft, setDraft] = useState(null); // { start, end, gesture, stroke, at } waiting for a question
  const [chip, setChip] = useState(null); // { start, end, at } after a text selection
  const [tip, setTip] = useState(null); // { ids, at, pinned }
  const [active, setActive] = useState(null);
  const [boxes, setBoxes] = useState({});
  const [listOpen, setListOpen] = useState(false);
  const [fresh, setFresh] = useState(() => new Set()); // just made: shown in full for a moment
  const [peek, setPeek] = useState(false); // quiet marks shown in full after a tap (phones have no hover)
  useEffect(() => {
    if (!peek) return;
    const t = setTimeout(() => setPeek(false), 5000);
    return () => clearTimeout(t);
  }, [peek]);
  const lit = (id) => id === "draft" || id === active || fresh.has(id) || !!tip?.ids.includes(id);
  const justMade = (id) => {
    setFresh((f) => new Set(f).add(id));
    setTimeout(() => setFresh((f) => { const n = new Set(f); n.delete(id); return n; }), 2000);
  };

  const placed = useMemo(() => marks.map((d, i) => ({ ...d, n: i, pos: reanchor(text, d.anchor) })), [marks, text]);
  const byId = useMemo(() => new Map(placed.map((d) => [String(d.id), d])), [placed]);
  const ranges = placed.filter((d) => d.pos).map((d) => ({ id: String(d.id), ...d.pos }));
  if (draft) ranges.push({ id: "draft", start: draft.start, end: draft.end });
  const segs = segments(text, ranges);
  const gestureOf = (id) => (id === "draft" ? draft?.gesture : byId.get(id)?.gesture);

  // Measure where each mark sits on screen, again whenever the text resizes or reflows.
  const measure = () => {
    const w = wrap.current;
    if (!w || !ranges.length) return setBoxes((b) => (Object.keys(b).length ? {} : b));
    const o = w.getBoundingClientRect();
    const next = {};
    for (const r of ranges) {
      const rects = [...w.querySelectorAll(`[data-ids~="${r.id}"]`)].flatMap((el) => [...el.getClientRects()].map((c) => rel(c, o))).filter((c) => c.w);
      if (rects.length) next[r.id] = { rects, box: union(rects) };
    }
    setBoxes((b) => (JSON.stringify(b) === JSON.stringify(next) ? b : next));
  };
  const key = ranges.map((r) => `${r.id}:${r.start}-${r.end}`).join(",");
  useLayoutEffect(measure, [key, text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wrap.current || !ranges.length) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { clearTimeout(press.current?.timer); document.documentElement.classList.remove("cta-drawing"); }, []);

  // A link from a list or the sessions view: scroll to the mark and make it glow.
  useEffect(() => {
    if (!focus) return;
    setActive(String(focus.id));
    for (let d = wrap.current?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true; // unfold it
    if (list) setListOpen(true);
    const t = setTimeout(() => wrap.current?.querySelector(`[data-ids~="${focus.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 350);
    return () => clearTimeout(t);
  }, [focus, list]);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setActive(null), 2400);
    return () => clearTimeout(t);
  }, [active]);

  // Selecting text (mouse, keyboard or a phone's long-press) offers "ask about this".
  useEffect(() => {
    let t;
    const onChange = () => {
      // While drawing, the browser's own selection (started by the press) must not grow or show.
      if (press.current?.drawing) { const sel = window.getSelection(); if (sel && !sel.isCollapsed) sel.removeAllRanges(); return; }
      clearTimeout(t);
      t = setTimeout(() => {
        const sel = window.getSelection();
        const el = textEl.current;
        if (!el || drawing || press.current?.drawing) return;
        if (!sel || sel.isCollapsed || !el.contains(sel.anchorNode) || !el.contains(sel.focusNode)) return setChip(null);
        const r = sel.getRangeAt(0);
        const [start, end] = snapToWords(text, offsetIn(el, r.startContainer, r.startOffset), offsetIn(el, r.endContainer, r.endOffset));
        if (end <= start) return setChip(null);
        const last = [...r.getClientRects()].at(-1) ?? r.getBoundingClientRect();
        const o = wrap.current.getBoundingClientRect();
        setChip({ start, end, at: { x: last.right - o.left, y: last.bottom - o.top } });
      }, 180);
    };
    document.addEventListener("selectionchange", onChange);
    return () => { document.removeEventListener("selectionchange", onChange); clearTimeout(t); };
  }, [text, drawing]);

  const local = (e) => {
    const o = wrap.current.getBoundingClientRect();
    return [e.clientX - o.left, e.clientY - o.top];
  };
  const begin = () => {
    const p = press.current;
    if (!p) return;
    p.drawing = true;
    setHold(null);
    setDrawing(true);
    setChip(null);
    setTip(null);
    window.getSelection()?.removeAllRanges();
    document.documentElement.classList.add("cta-drawing"); // no text selection anywhere on the page while drawing
    try { wrap.current.setPointerCapture(p.id); } catch { /* pointer already gone */ }
    setInk([p.start]);
  };
  // Presses are caught on the wrapper, which reaches a little past the text on every side, because a
  // circle around a word usually starts outside it: in the margin, or between lines.
  const onPointerDown = (e) => {
    if (e.button !== 0 || draft) return;
    if (e.target.closest?.(".cta-pop, .cta-chip, .cta-badge, .cta-list-wrap, button, a, input, textarea")) return;
    if (e.pointerType === "touch" && !marker) return; // fingers scroll and select natively
    const p = local(e);
    press.current = { id: e.pointerId, start: p, pts: [p], drawing: false, timer: null };
    if (e.pointerType === "pen" || e.altKey || marker) { e.preventDefault(); begin(); }
    else { press.current.timer = setTimeout(begin, HOLD_MS); setHold(p); }
  };
  const onPointerMove = (e) => {
    const p = press.current;
    if (!p || e.pointerId !== p.id) return;
    const pt = local(e);
    if (!p.drawing) {
      if (Math.hypot(pt[0] - p.start[0], pt[1] - p.start[1]) > MOVE_PX) { clearTimeout(p.timer); press.current = null; setHold(null); }
      return;
    }
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    const last = p.pts.at(-1);
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 2) { p.pts.push(pt); setInk([...p.pts]); }
  };
  const finish = (e) => {
    const p = press.current;
    if (!p || (e && e.pointerId !== p.id)) return;
    clearTimeout(p.timer);
    press.current = null;
    setHold(null);
    if (!p.drawing) return;
    document.documentElement.classList.remove("cta-drawing");
    setDrawing(false);
    setInk(null);
    window.getSelection()?.removeAllRanges();
    const o = wrap.current.getBoundingClientRect();
    const read = p.pts.length > 3 && readStroke(p.pts, wordBoxes(textEl.current, o));
    if (!read) return;
    const [start, end] = snapToWords(text, Math.min(...read.words.map((w) => w.start)), Math.max(...read.words.map((w) => w.end)));
    const b = union(read.words);
    const step = Math.max(1, Math.ceil(p.pts.length / 120));
    const stroke = p.pts.filter((_, i) => i % step === 0 || i === p.pts.length - 1).map(([x, y]) => [(x - b.x) / (b.w || 1), (y - b.y) / (b.h || 1)]);
    setDraft({ start, end, gesture: read.gesture, stroke, at: { x: p.pts.at(-1)[0], y: b.y + b.h } });
  };

  // Tooltips: hover on a mouse, tap or click anywhere.
  const idsAt = (el) => (el?.closest?.("[data-ids]")?.dataset.ids ?? "").split(" ").filter((id) => id && id !== "draft");
  const tipFor = (e, pinned) => {
    const ids = idsAt(e.target);
    if (!ids.length) return false;
    const o = wrap.current.getBoundingClientRect();
    const r = e.target.closest("[data-ids]").getBoundingClientRect();
    clearTimeout(hideTimer.current);
    setTip({ ids, pinned, at: { x: r.left - o.left, y: r.bottom - o.top } });
    return true;
  };
  // Hovering waits a moment, so marks don't flash up as the text scrolls under a resting mouse.
  const overTimer = useRef(null);
  const onOver = (e) => {
    if (e.pointerType !== "mouse" || press.current || tip?.pinned || !idsAt(e.target).length) return;
    clearTimeout(overTimer.current);
    const ev = { target: e.target };
    overTimer.current = setTimeout(() => tipFor(ev, false), 350);
  };
  const onOut = () => { clearTimeout(overTimer.current); if (!tip?.pinned) { clearTimeout(hideTimer.current); hideTimer.current = setTimeout(() => setTip(null), 200); } };
  const onClick = (e) => {
    if (window.getSelection()?.isCollapsed === false) return;
    if (tipFor(e, true)) setActive(idsAt(e.target)[0]);
    else if (quiet && e.nativeEvent.pointerType !== "mouse") setPeek((v) => !v);
  };
  useEffect(() => {
    if (!tip?.pinned && !draft) return;
    const away = (e) => { if (!wrap.current?.contains(e.target)) setTip(null); };
    const esc = (e) => { if (e.key === "Escape") { setTip(null); setDraft(null); } };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [tip, draft]);

  const shown = (b) => b && b.box.w > 0;
  const strokes = ranges.map((r) => {
    const b = boxes[r.id];
    if (!shown(b)) return null;
    const g = gestureOf(r.id);
    const d = r.id === "draft" ? draft : byId.get(r.id);
    const cls = `cta-ink-${g} ${active === r.id ? "on" : ""} ${lit(r.id) ? "lit" : ""} ${d?.status === "resolved" ? "res" : ""}`;
    if (g === "circle" && d?.stroke?.length > 1) {
      const pts = d.stroke.map(([x, y]) => [b.box.x + x * b.box.w, b.box.y + y * b.box.h]);
      return <path key={r.id} d={path(pts)} className={cls} />;
    }
    if (g === "underline") return <path key={r.id} d={underlinePath(b.rects, ((typeof d?.id === "number" ? d.id : 7) * 31) % 233280)} className={cls} />;
    return null;
  });

  const tipItems = (tip?.ids ?? []).map((id) => byId.get(id)).filter(Boolean);
  const boxW = wrap.current?.clientWidth ?? 600;
  const place = (at, width) => ({ left: Math.max(0, Math.min(at.x - 12, boxW - width)), top: at.y + 8 });
  const openIt = onOpen && ((d) => { setTip(null); onOpen(d); });

  return (
    <div className={`cta-markable ${drawing ? "drawing" : ""} ${marker ? "marker" : ""} ${quiet && !peek ? "quiet" : ""} ${className}`} ref={wrap}
         onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={finish} onPointerCancel={finish}>
      <div className="cta-text" ref={textEl} data-label={label || undefined}
           onPointerOver={onOver} onPointerOut={onOut} onClick={onClick}>
        {segs.map((s) => {
          const piece = text.slice(s.from, s.to);
          if (!s.ids.length) return piece;
          const kinds = new Set(s.ids.map(gestureOf));
          const resolved = s.ids.every((id) => id === "draft" || byId.get(id)?.status === "resolved");
          return (
            <span key={s.from} data-ids={s.ids.join(" ")}
                  className={`cta-m ${kinds.has("highlight") ? "hl" : ""} ${s.ids.includes(active) ? "on" : ""} ${s.ids.some(lit) ? "lit" : ""} ${resolved ? "res" : ""} ${s.ids.length > 1 ? "multi" : ""}`}>
              {piece}
            </span>
          );
        })}
      </div>

      <svg className="cta-ink" aria-hidden="true">
        {strokes}
        {ink && <path d={path(ink)} className="cta-ink-live" />}
      </svg>
      {hold && <span className="cta-hold" style={{ left: hold[0], top: hold[1] }} aria-hidden="true" />}

      {placed.filter((d) => shown(boxes[String(d.id)])).map((d) => {
        const b = boxes[String(d.id)].box;
        return (
          <button key={d.id} type="button" className={`cta-badge ${active === String(d.id) ? "on" : ""} ${lit(String(d.id)) ? "lit" : ""} ${d.status === "resolved" ? "res" : ""}`}
                  style={{ left: b.x + b.w + 2, top: b.y - 10 }} aria-label={`doubt ${d.n + 1}: ${d.question}`}
                  onClick={(e) => { e.stopPropagation(); setActive(String(d.id)); setTip({ ids: [String(d.id)], pinned: true, at: { x: b.x, y: b.y + b.h } }); }}>
            {num(d.n)}
          </button>
        );
      })}

      {chip && !draft && (
        <button type="button" className="cta-chip" style={place(chip.at, 150)}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => { setDraft({ start: chip.start, end: chip.end, gesture: "highlight", stroke: null, at: chip.at }); setChip(null); window.getSelection()?.removeAllRanges(); }}>
          ✎ ask about this
        </button>
      )}

      {draft && <AskBox target={target} text={text} draft={draft} api={api} style={place(draft.at, 360)}
                        onCancel={() => setDraft(null)}
                        onDone={(d) => { api.add(d); justMade(String(d.id)); setDraft(null); setActive(String(d.id)); setTip({ ids: [String(d.id)], pinned: true, at: draft.at }); }} />}

      {tip && tipItems.length > 0 && !draft && (
        <div className="cta-pop cta-tip" style={place(tip.at, 380)} role="dialog" aria-label="your doubts on this part"
             onPointerEnter={() => clearTimeout(hideTimer.current)} onPointerLeave={onOut}>
          {tipItems.map((d) => <DoubtBody key={d.id} d={d} api={api} short={!tip.pinned} onOpen={openIt} />)}
        </div>
      )}

      {list && placed.length > 0 && (
        <div className="cta-list-wrap">
          <button type="button" className="cta-list-h" aria-expanded={listOpen} onClick={() => setListOpen((v) => !v)}>
            {listOpen ? "▾" : "▸"} {listLabel} <span>{placed.filter((d) => d.status !== "resolved").length} open · {placed.length}</span>
          </button>
          {listOpen && (
            <ol className="cta-list">
              {placed.map((d) => (
                <li key={d.id} className={`${active === String(d.id) ? "on" : ""} ${d.status === "resolved" ? "res" : ""}`}>
                  <button type="button" className="cta-jump" disabled={!d.pos}
                          onClick={() => { setActive(String(d.id)); wrap.current?.querySelector(`[data-ids~="${d.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }); }}>
                    <span className="cta-n">{num(d.n)}</span>
                    <span className="cta-quote">“{d.anchor.quote}”</span>
                    {!d.pos && <span className="cta-gone" title="The text's wording changed, so this mark can't be placed any more">detached</span>}
                  </button>
                  <DoubtBody d={d} api={api} onOpen={openIt} />
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

// One question and its answer, with what you can do to it.
export function DoubtBody({ d, api, short = false, onOpen }) {
  const [more, setMore] = useState(false);
  const cut = short && !more && d.answer.length > 260;
  const kids = api.childrenOf(d.id);
  const branches = kids.filter((k) => k.kind === "branch").length, follow = kids.length - branches;
  return (
    <div className="cta-body">
      <p className="cta-q"><b>you asked</b> {d.question}</p>
      <p className="cta-a">{cut ? `${d.answer.slice(0, 240).trimEnd()}…` : d.answer}</p>
      <div className="cta-actions">
        {cut && <button type="button" className="cta-mini" onClick={() => setMore(true)}>read all</button>}
        {onOpen && (
          <button type="button" className="cta-mini cta-go" onClick={() => onOpen(d)}
                  title="Ask a follow-up, or mark part of this answer to go off on a tangent">
            {kids.length ? `thread: ${[branches && `${branches} tangent${branches > 1 ? "s" : ""}`, follow && `${follow} follow-up${follow > 1 ? "s" : ""}`].filter(Boolean).join(", ")} →` : "follow up / tangent →"}
          </button>
        )}
        <button type="button" className={`cta-mini ${d.status === "resolved" ? "on" : ""}`}
                onClick={() => api.setStatus(d.id, d.status === "resolved" ? "open" : "resolved")}>
          {d.status === "resolved" ? "✓ got it" : "○ mark got it"}
        </button>
        <ConfirmButton ask={kids.length ? "delete it and its thread?" : "delete this doubt?"} onConfirm={() => api.remove(d.id)} />
      </div>
    </div>
  );
}

function AskBox({ target, text, draft, api, style, onCancel, onDone }) {
  const [intent, setIntent] = useState(DEFAULT_INTENT[draft.gesture]);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef(null);
  const form = useRef(null);
  useEffect(() => () => abort.current?.abort(), []);
  const quote = text.slice(draft.start, draft.end);

  const submit = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setAnswer("");
    abort.current = new AbortController();
    const q = (form.current?.querySelector("textarea")?.value ?? question).trim();
    try {
      const doubt = await api.ask({ ...target, anchor: makeAnchor(text, draft.start, draft.end), stroke: draft.stroke, gesture: draft.gesture,
                                    intent: q && intent === DEFAULT_INTENT[draft.gesture] ? "ask" : intent, question: q }, setAnswer, abort.current.signal);
      onDone(doubt);
    } catch (err) {
      if (err.name !== "AbortError") setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="cta-pop cta-ask" style={style} onSubmit={submit} ref={form} onPointerDown={(e) => e.stopPropagation()}>
      <p className="cta-ask-quote">“{clip(quote, 140)}”</p>
      <div className="cta-intents" role="group" aria-label="what you want">
        {INTENTS.map(([k, label]) => (
          <button key={k} type="button" className={`cta-intent ${intent === k ? "on" : ""}`} aria-pressed={intent === k} onClick={() => setIntent(k)} disabled={busy}>{label}</button>
        ))}
      </div>
      <textarea aria-label="Your question about this part" autoFocus rows={2} value={question} disabled={busy} placeholder="ask about this… (or just press enter)"
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) submit(e); if (e.key === "Escape") onCancel(); }} />
      {(busy || answer) && <p className="cta-answer" aria-live="polite">{answer || "thinking…"}</p>}
      {error && <p className="cta-error" role="alert">{error}</p>}
      <div className="cta-btns">
        <MicButton value={question} onChange={setQuestion} onSend={() => form.current?.requestSubmit()} disabled={busy} />
        <span className="cta-grow" />
        <button type="button" className="cta-mini" onClick={() => { abort.current?.abort(); onCancel(); }}>{busy ? "stop" : "cancel"}</button>
        <button type="submit" className="cta-mini on" disabled={busy}>{busy ? "answering…" : "ask"}</button>
      </div>
    </form>
  );
}

// A plain question box (no mark): follow-ups in a thread, or "ask anything" in a session.
export function QuestionBox({ api, body, placeholder, onDone, autoFocus = false }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef(null);
  const form = useRef(null);
  useEffect(() => () => abort.current?.abort(), []);
  const submit = async (e) => {
    e?.preventDefault();
    const q = (form.current?.querySelector("textarea")?.value ?? question).trim();
    if (busy || !q) return;
    setBusy(true);
    setError("");
    setAnswer("");
    abort.current = new AbortController();
    try {
      const d = await api.ask({ ...body, intent: "ask", question: q }, setAnswer, abort.current.signal);
      api.add(d);
      setQuestion("");
      setAnswer("");
      onDone?.(d);
    } catch (err) {
      if (err.name !== "AbortError") setError(err.message);
    }
    setBusy(false);
  };
  return (
    <form className="cta-qbox" onSubmit={submit} ref={form}>
      {busy && <div className="cta-pending"><p className="cta-q"><b>you asked</b> {question}</p><p className="cta-answer" aria-live="polite">{answer || "thinking…"}</p></div>}
      <textarea aria-label={placeholder} rows={2} value={question} disabled={busy} placeholder={placeholder} autoFocus={autoFocus}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) submit(e); }} />
      {error && <p className="cta-error" role="alert">{error}</p>}
      <div className="cta-btns">
        <MicButton value={question} onChange={setQuestion} onSend={() => form.current?.requestSubmit()} disabled={busy} />
        <span className="cta-grow" />
        {busy && <button type="button" className="cta-mini" onClick={() => abort.current?.abort()}>stop</button>}
        <button type="submit" className="cta-mini on" disabled={busy || !question.trim()}>{busy ? "answering…" : "ask"}</button>
      </div>
    </form>
  );
}
