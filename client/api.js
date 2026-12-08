// Talking to the circle-to-ask router: one hook that loads everything once and keeps it in step.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const json = { "Content-Type": "application/json" };

// The browser's calendar date (YYYY-MM-DD). Sessions follow the user's midnight, not the server's.
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Sends a question and reads the streamed answer: onText(text so far); resolves with the saved doubt.
export async function streamAsk(base, body, onText, signal) {
  const r = await fetch(`${base}/doubts`, { method: "POST", headers: json, credentials: "same-origin", body: JSON.stringify({ ...body, day: today() }), signal });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't ask that. Try again.");
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "", text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (let i; (i = buf.indexOf("\n\n")) >= 0;) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(chunk)?.[1];
      const data = JSON.parse(/^data: (.*)$/m.exec(chunk)?.[1] ?? "null");
      if (event === "delta") onText((text += data.text));
      else if (event === "done") return data.doubt;
      else if (event === "error") throw new Error(data.error);
    }
  }
  throw new Error("The answer was cut off. Try again.");
}

// Everything the components need: doubts (marks, tangents, follow-ups, chats), the daily sessions,
// and which texts are marked done. `base` is where the router is mounted, e.g. "/api/ask".
export function useAsk(base) {
  const [all, setAll] = useState(null); // null while loading, "error" if it failed
  const [sessions, setSessions] = useState([]);
  const [done, setDoneSet] = useState(() => new Set());
  const [doneReady, setDoneReady] = useState(false);
  const opened = useRef(new Set());
  const get = useCallback((path) => fetch(`${base}${path}`, { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))), [base]);
  const send = useCallback((method, path, body) => fetch(`${base}${path}`, { method, headers: json, credentials: "same-origin", body: body && JSON.stringify(body) }).catch(() => {}), [base]);

  const reloadSessions = useCallback(() => get("/sessions").then(setSessions, () => {}), [get]);
  useEffect(() => {
    get("/doubts").then(setAll, () => setAll("error"));
    get("/done").then((list) => { setDoneSet(new Set(list)); setDoneReady(true); }, () => {});
    reloadSessions();
  }, [get, reloadSessions]);

  const list = Array.isArray(all) ? all : [];
  const index = useMemo(() => {
    const byId = new Map(), bySource = new Map(), children = new Map();
    for (const d of list) {
      byId.set(d.id, d);
      if (d.kind === "note") (bySource.get(d.source) ?? bySource.set(d.source, []).get(d.source)).push(d);
      if (d.parent_id) (children.get(d.parent_id) ?? children.set(d.parent_id, []).get(d.parent_id)).push(d);
    }
    return { byId, bySource, children };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all]);

  // The thread a doubt belongs to, from its first question down to it.
  const pathTo = useCallback((id) => {
    const out = [];
    for (let d = index.byId.get(id); d && out.length < 50; d = d.parent_id ? index.byId.get(d.parent_id) : null) out.unshift(d);
    return out;
  }, [index]);
  // A doubt and everything that grew from it.
  const subtree = useCallback((id) => {
    const out = [];
    const walk = (x) => { out.push(x); for (const c of index.children.get(x) ?? []) walk(c.id); };
    walk(id);
    return out;
  }, [index]);

  const titleTimer = useRef(null);
  return {
    base,
    state: all,
    list,
    byId: index.byId,
    bySource: index.bySource,
    childrenOf: (id) => index.children.get(id) ?? [],
    pathTo,
    subtree,
    ask: (body, onText, signal) => streamAsk(base, body, onText, signal),
    add: (d) => {
      setAll((p) => [...(Array.isArray(p) ? p : []), d]);
      reloadSessions();
      // The server names the session in the background after a question; pick the name up.
      clearTimeout(titleTimer.current);
      titleTimer.current = setTimeout(reloadSessions, 4000);
    },
    setStatus: (id, status) => {
      setAll((p) => p.map((d) => (d.id === id ? { ...d, status } : d)));
      send("PATCH", `/doubts/${id}`, { status });
    },
    remove: (id) => {
      const gone = new Set(subtree(id));
      setAll((p) => p.filter((d) => !gone.has(d.id)));
      send("DELETE", `/doubts/${id}`).then(reloadSessions);
    },

    sessions,
    reloadSessions,
    sessionEvents: (id) => get(`/sessions/${id}/events`),
    renameSession: (id, title) => {
      setSessions((p) => p.map((s) => (s.id === id ? { ...s, title } : s)));
      send("PATCH", `/sessions/${id}`, { title });
    },
    removeSession: (id) => {
      setSessions((p) => p.filter((s) => s.id !== id));
      setAll((p) => (Array.isArray(p) ? p.filter((d) => d.session_id !== id) : p));
      send("DELETE", `/sessions/${id}`);
    },

    done,
    doneReady,
    setDone: (source, on) => {
      setDoneSet((p) => { const n = new Set(p); on ? n.add(source) : n.delete(source); return n; });
      send("POST", "/events", { kind: on ? "done" : "undone", source, day: today() }).then(reloadSessions);
    },
    importDone: (sources) => {
      if (!sources.length) return;
      setDoneSet((p) => new Set([...p, ...sources]));
      send("POST", "/done/import", { sources });
    },
    // Logged once per text per day, so the day's session shows what was read.
    opened: (source) => {
      const k = `${today()}|${source}`;
      if (opened.current.has(k)) return;
      opened.current.add(k);
      send("POST", "/events", { kind: "opened", source, day: today() }).then(reloadSessions);
    },
  };
}
