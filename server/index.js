// circle-to-ask, server side: an Express router that stores marks, questions, answers, tangents
// and daily study sessions in Postgres, and gets answers from Google's Gemini API (free tier).
//
//   import { createAskRouter } from "circle-to-ask/server";
//   app.use("/api/ask", createAskRouter({
//     pool,                                         // a pg Pool
//     resolveSource: async (id) => ({ title, text }), // the text a mark was made on, by your id
//     isAllowed: (req) => true,                     // who may use it (each call to Gemini counts)
//     ownerOf: (req) => "me",                       // whose doubts these are
//   }));
//
// Needs GEMINI_API_KEY in the environment (or the apiKey option). The key never reaches the browser.
//
// Four kinds of question, told apart by what the browser sends to POST /doubts:
//   note     { source, anchor, gesture }   mark part of a text
//   branch   { parent, anchor, gesture }   mark part of an earlier answer (a tangent)
//   followup { parent }                    ask more about an earlier answer
//   chat     {}                            "ask anything" in the day's session
// Every doubt points at what it came from (parent_id), so a question deep in a tangent is answered
// with the whole trail that led to it. Sessions are one per calendar day, in the browser's time zone.
import express from "express";
import rateLimit from "express-rate-limit";
import { ApiError, GoogleGenAI, ThinkingLevel } from "@google/genai";
import { schema } from "./schema.js";
import { INTENTS, buildPrompt, systemPrompt } from "./prompt.js";

export { buildPrompt, systemPrompt, INTENTS } from "./prompt.js";

const GESTURES = ["circle", "underline", "highlight"];
const COLS = "id, session_id, parent_id, kind, source, anchor, stroke, gesture, intent, question, answer, status, created_at";
const asText = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const clip = (s, n) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

// The browser's local date, so "a new session every day" follows the user's midnight, not the server's.
export function dayOf(v) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}T12:00:00Z`);
  return Number.isFinite(t) && Math.abs(t - Date.now()) < 2 * 86400000 ? v : null;
}

function cleanStroke(s) {
  if (!Array.isArray(s)) return null;
  const pts = s.slice(0, 200).filter((p) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && n > -1 && n < 2));
  return pts.length >= 2 ? pts.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]) : null;
}

function anchorIn(text, a) {
  const start = Number(a?.start), end = Number(a?.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > text.length || end - start > 2000) return null;
  return { start, end, quote: text.slice(start, end), prefix: text.slice(Math.max(0, start - 32), start), suffix: text.slice(end, end + 32) };
}

export function createAskRouter({
  pool,
  resolveSource,
  isAllowed = () => true,
  ownerOf = () => "me",
  purpose,
  instructions,
  prefix = "ask_",
  apiKey = () => process.env.GEMINI_API_KEY?.trim(),
  model = () => process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite", // free on the Gemini API
  dailyLimit = () => Number(process.env.ASK_DAILY_LIMIT) || 200,
  perMinute = 20,
}) {
  if (!pool || typeof resolveSource !== "function") throw new Error("circle-to-ask: pool and resolveSource are required");
  if (!/^[a-z_][a-z0-9_]*$/.test(prefix)) throw new Error("circle-to-ask: prefix must be a plain SQL name");
  const T = (name) => `${prefix}${name}`;
  const SYSTEM = systemPrompt(purpose, instructions);
  const NOT_SET_UP = "Answers aren't set up yet: add GEMINI_API_KEY to the server's environment and restart it.";

  const router = express.Router();
  let ready = null;
  const ensure = () => (ready ??= pool.query(schema(prefix)).catch((err) => { ready = null; throw err; }));
  let client = null, clientKey = "";
  const gemini = () => {
    if (!client || clientKey !== apiKey()) { clientKey = apiKey(); client = new GoogleGenAI({ apiKey: clientKey }); }
    return client;
  };

  const sessionFor = async (owner, day) => {
    const { rows } = await pool.query(
      `INSERT INTO ${T("sessions")} (owner, day) VALUES ($1, COALESCE($2::date, CURRENT_DATE))
       ON CONFLICT (owner, day) DO UPDATE SET owner = EXCLUDED.owner RETURNING id`,
      [owner, dayOf(day)]
    );
    return rows[0].id;
  };
  const countRequest = (usage = {}) => pool.query(
    `INSERT INTO ${T("usage")} (day, requests, input_tokens, output_tokens) VALUES (CURRENT_DATE, 1, $1, $2)
     ON CONFLICT (day) DO UPDATE SET requests = ${T("usage")}.requests + 1,
       input_tokens = ${T("usage")}.input_tokens + $1, output_tokens = ${T("usage")}.output_tokens + $2`,
    [usage.promptTokenCount ?? 0, (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0)]
  );

  // A short name for the day's session from what was asked, refreshed after the 1st, 3rd and 6th
  // question unless renamed by hand. Best effort: a failure just keeps the old name.
  const nameSession = async (sessionId) => {
    try {
      const { rows } = await pool.query(
        `SELECT d.question, d.anchor, s.title_set FROM ${T("doubts")} d JOIN ${T("sessions")} s ON s.id = d.session_id
         WHERE d.session_id = $1 ORDER BY d.created_at`, [sessionId]
      );
      if (!rows.length || rows[0].title_set || ![1, 3, 6].includes(rows.length)) return;
      const res = await gemini().models.generateContent({
        model: model(),
        contents: `Give a 2–6 word title for a study session from these questions. Name the topics, like "KV cache and quantization". Reply with the title only.\n\n${rows.map((r) => `- ${r.anchor?.quote ? `"${clip(r.anchor.quote, 80)}": ` : ""}${clip(r.question, 160)}`).join("\n")}`,
        config: { maxOutputTokens: 400, thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
      });
      await countRequest(res.usageMetadata);
      const title = asText(res.text?.replace(/["*#\n]/g, " ").replace(/\s+/g, " "), 80);
      if (title) await pool.query(`UPDATE ${T("sessions")} SET title = $1 WHERE id = $2 AND NOT title_set`, [title, sessionId]);
    } catch (err) {
      console.error("circle-to-ask: session title failed:", err?.message ?? err);
    }
  };

  router.use((req, res, next) => {
    if (!isAllowed(req)) return res.status(401).json({ error: "Sign in to use this." });
    req.askOwner = String(ownerOf(req) ?? "");
    if (!req.askOwner) return res.status(401).json({ error: "Sign in to use this." });
    res.set("Cache-Control", "no-store");
    ensure().then(() => next(), next);
  });

  // ---- doubts ----
  router.get("/doubts", async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT ${COLS} FROM ${T("doubts")} WHERE owner = $1 ORDER BY created_at, id`, [req.askOwner]);
      res.json(rows);
    } catch (err) { next(err); }
  });

  const askLimit = rateLimit({ windowMs: 60 * 1000, limit: perMinute, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "Slow down a little: too many questions this minute." } });

  // Streams the answer as server-sent events: "delta" {text} while it's written, then "done" {doubt}.
  router.post("/doubts", askLimit, async (req, res, next) => {
    try {
      const owner = req.askOwner;
      const b = req.body ?? {};
      const intent = b.intent in INTENTS ? b.intent : "ask";
      const question = asText(b.question, 1000);
      const hasMark = !!b.anchor && typeof b.anchor === "object";
      const parentId = b.parent == null ? null : Number(b.parent);
      const kind = parentId ? (hasMark ? "branch" : "followup") : b.source ? "note" : "chat";
      const marks = kind === "note" || kind === "branch";
      const gesture = marks ? (GESTURES.includes(b.gesture) ? b.gesture : null) : null;
      if (marks && !gesture) return res.status(400).json({ error: "Unknown mark." });
      if (!question && (intent === "ask" || !marks)) return res.status(400).json({ error: "Type a question, or pick what you want." });

      let trail = [], source = null, sourceId = null, sourceMark = null, branchMark = null;
      if (parentId) {
        // The thread from its first question down to the parent…
        const { rows } = await pool.query(
          `WITH RECURSIVE up AS (
             SELECT ${COLS}, 0 AS depth FROM ${T("doubts")} WHERE id = $1 AND owner = $2
             UNION ALL SELECT ${COLS.split(", ").map((c) => `d.${c}`).join(", ")}, up.depth + 1
               FROM ${T("doubts")} d JOIN up ON d.id = up.parent_id WHERE up.depth < 40
           ) SELECT * FROM up ORDER BY depth DESC`, [parentId, owner]
        );
        if (!rows.length) return res.status(404).json({ error: "That answer is gone. Reload the page." });
        // …with the follow-ups asked along the way, in the order they were asked.
        const followups = (await pool.query(
          `SELECT ${COLS} FROM ${T("doubts")} WHERE owner = $1 AND kind = 'followup' AND parent_id = ANY($2::int[]) ORDER BY created_at, id`,
          [owner, rows.map((r) => r.parent_id).filter(Boolean).concat(kind === "followup" ? [parentId] : [])]
        )).rows;
        for (const r of rows) {
          if (r.kind === "followup") trail.push(...followups.filter((f) => f.parent_id === r.parent_id && f.created_at < r.created_at));
          trail.push(r);
        }
        if (kind === "followup") trail.push(...followups.filter((f) => f.parent_id === parentId));
        if (rows[0].source) { sourceId = rows[0].source; source = await resolveSource(sourceId, req); }
        if (kind === "branch") {
          branchMark = anchorIn(rows.at(-1).answer, b.anchor);
          if (!branchMark) return res.status(400).json({ error: "That mark doesn't fit the answer. Reload and try again." });
        }
      } else if (kind === "note") {
        sourceId = asText(b.source, 2000);
        source = await resolveSource(sourceId, req);
        if (!source?.text) return res.status(400).json({ error: "Unknown text." });
        sourceMark = anchorIn(source.text, b.anchor);
        if (!sourceMark) return res.status(400).json({ error: "That mark doesn't fit the text. Reload and try again." });
      }
      const anchor = sourceMark ?? branchMark;
      if (anchor && typeof b.anchor?.quote === "string" && b.anchor.quote !== anchor.quote) {
        return res.status(409).json({ error: "The text changed since the page loaded. Reload and mark it again." });
      }

      if (!apiKey()) return res.status(503).json({ error: NOT_SET_UP });
      const used = await pool.query(`SELECT requests FROM ${T("usage")} WHERE day = CURRENT_DATE`);
      if ((used.rows[0]?.requests ?? 0) >= dailyLimit()) {
        return res.status(429).json({ error: `That's ${dailyLimit()} questions today, the daily limit. It resets at midnight.` });
      }
      const sessionId = await sessionFor(owner, b.day);

      const { rows: recent } = await pool.query(
        `SELECT source, anchor, question, answer, kind FROM ${T("doubts")} WHERE owner = $1 ORDER BY created_at DESC LIMIT 40`, [owner]
      );
      const inTrail = new Set(trail.map((d) => d.question));
      const earlier = kind === "note" ? recent.filter((d) => d.kind === "note" && d.source === sourceId).slice(0, 6).reverse() : [];
      const elsewhere = recent.filter((d) => !inTrail.has(d.question) && (kind !== "note" || d.source !== sourceId)).slice(0, 8);

      res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      const stop = new AbortController();
      res.on("close", () => { if (!res.writableEnded) stop.abort(); });

      let answer = "", usage = {}, finish = "", blocked = "";
      try {
        const start = () => gemini().models.generateContentStream({
          model: model(),
          contents: buildPrompt({ source, sourceMark, trail, branchMark, kind, gesture, intent, question, earlier, elsewhere }),
          config: {
            systemInstruction: SYSTEM,
            maxOutputTokens: 4096, // includes the model's thinking
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            abortSignal: stop.signal,
          },
        });
        // The free model is sometimes briefly overloaded (503): wait a moment and try once more.
        const stream = await start().catch(async (err) => {
          if (!(err instanceof ApiError) || err.status !== 503 || stop.signal.aborted) throw err;
          await new Promise((r) => setTimeout(r, 1500));
          return start();
        });
        for await (const chunk of stream) {
          const t = chunk.text;
          if (t) { answer += t; send("delta", { text: t }); }
          if (chunk.usageMetadata) usage = chunk.usageMetadata;
          finish = chunk.candidates?.[0]?.finishReason ?? finish;
          blocked = chunk.promptFeedback?.blockReason ?? blocked;
        }
        await countRequest(usage);
        answer = answer.trim();
        if (blocked || (!answer && /SAFETY|PROHIBITED|BLOCKLIST/.test(finish))) return send("error", { error: "Gemini declined to answer that one. Try rewording it." }), res.end();
        if (!answer) return send("error", { error: "No answer came back. Try again." }), res.end();
        if (finish === "MAX_TOKENS") answer += " …(cut off: ask a follow-up for the rest)";
        const { rows } = await pool.query(
          `INSERT INTO ${T("doubts")} (owner, session_id, parent_id, kind, source, anchor, stroke, gesture, intent, question, answer)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${COLS}`,
          [owner, sessionId, parentId, kind, kind === "note" ? sourceId : null, anchor,
           JSON.stringify(anchor ? cleanStroke(b.stroke) : null), gesture, intent, question || INTENTS[intent], answer]
        );
        send("done", { doubt: rows[0] });
        nameSession(sessionId);
      } catch (err) {
        if (res.writableEnded || res.destroyed || stop.signal.aborted) return;
        const status = err instanceof ApiError ? err.status : 0;
        const msg = (status === 400 && /api key/i.test(String(err.message))) || status === 401 || status === 403
          ? "Gemini didn't accept the API key. Check GEMINI_API_KEY."
          : status === 429 ? "The free Gemini limit is used up for now. Try again in a minute (or tomorrow if it's the daily limit)."
          : status === 503 ? "Gemini is busy right now. Try again in a moment."
          : status === 404 ? `Gemini doesn't know the model "${model()}". Set GEMINI_MODEL to a current free model.`
          : "Something went wrong getting the answer. Try again.";
        console.error("circle-to-ask: answer failed:", status, err?.message ?? err);
        send("error", { error: msg });
      }
      res.end();
    } catch (err) { next(err); }
  });

  router.patch("/doubts/:id", async (req, res, next) => {
    try {
      const status = ["open", "resolved"].includes(req.body?.status) ? req.body.status : null;
      if (!status) return res.status(400).json({ error: "Status must be open or resolved." });
      const { rows } = await pool.query(
        `UPDATE ${T("doubts")} SET status = $1 WHERE id = $2 AND owner = $3 RETURNING id, status`, [status, Number(req.params.id) || 0, req.askOwner]
      );
      rows.length ? res.json(rows[0]) : res.status(404).json({ error: "No such doubt." });
    } catch (err) { next(err); }
  });

  // Deleting a doubt also deletes the tangents and follow-ups that grew from it.
  router.delete("/doubts/:id", async (req, res, next) => {
    try {
      const r = await pool.query(`DELETE FROM ${T("doubts")} WHERE id = $1 AND owner = $2`, [Number(req.params.id) || 0, req.askOwner]);
      r.rowCount ? res.status(204).end() : res.status(404).json({ error: "No such doubt." });
    } catch (err) { next(err); }
  });

  // ---- sessions (one per day) ----
  router.get("/sessions", async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT s.id, to_char(s.day, 'YYYY-MM-DD') AS day, s.title,
           (SELECT count(*) FROM ${T("doubts")} d WHERE d.session_id = s.id)::int AS doubts,
           (SELECT count(*) FROM ${T("events")} e WHERE e.session_id = s.id AND e.kind = 'opened')::int AS opened,
           (SELECT count(*) FROM ${T("events")} e WHERE e.session_id = s.id AND e.kind = 'done')::int AS done
         FROM ${T("sessions")} s WHERE s.owner = $1 ORDER BY s.day DESC`, [req.askOwner]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.get("/sessions/:id/events", async (req, res, next) => {
    try {
      const { rows } = await pool.query(
        `SELECT kind, source, at FROM ${T("events")} WHERE session_id = $1 AND owner = $2 ORDER BY at`, [Number(req.params.id) || 0, req.askOwner]
      );
      res.json(rows);
    } catch (err) { next(err); }
  });

  router.patch("/sessions/:id", async (req, res, next) => {
    try {
      const title = asText(req.body?.title, 80);
      const { rows } = await pool.query(
        `UPDATE ${T("sessions")} SET title = $1, title_set = $2 WHERE id = $3 AND owner = $4 RETURNING id, title`,
        [title || null, !!title, Number(req.params.id) || 0, req.askOwner]
      );
      rows.length ? res.json(rows[0]) : res.status(404).json({ error: "No such session." });
    } catch (err) { next(err); }
  });

  // Deleting a session deletes its doubts and history ("done" marks themselves stay).
  router.delete("/sessions/:id", async (req, res, next) => {
    try {
      const r = await pool.query(`DELETE FROM ${T("sessions")} WHERE id = $1 AND owner = $2`, [Number(req.params.id) || 0, req.askOwner]);
      r.rowCount ? res.status(204).end() : res.status(404).json({ error: "No such session." });
    } catch (err) { next(err); }
  });

  // ---- what was studied: texts opened, things marked done ----
  router.post("/events", async (req, res, next) => {
    try {
      const kind = ["opened", "done", "undone"].includes(req.body?.kind) ? req.body.kind : null;
      const source = asText(req.body?.source, 2000);
      if (!kind || !source) return res.status(400).json({ error: "Unknown event." });
      const sessionId = await sessionFor(req.askOwner, req.body?.day);
      if (kind === "undone") {
        await pool.query(`DELETE FROM ${T("done")} WHERE owner = $1 AND source = $2`, [req.askOwner, source]);
        await pool.query(`DELETE FROM ${T("events")} WHERE session_id = $1 AND kind = 'done' AND source = $2`, [sessionId, source]);
      } else {
        await pool.query(`INSERT INTO ${T("events")} (owner, session_id, kind, source) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [req.askOwner, sessionId, kind, source]);
        if (kind === "done") await pool.query(`INSERT INTO ${T("done")} (owner, source) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [req.askOwner, source]);
      }
      res.status(204).end();
    } catch (err) { next(err); }
  });

  router.get("/done", async (req, res, next) => {
    try {
      const { rows } = await pool.query(`SELECT source FROM ${T("done")} WHERE owner = $1`, [req.askOwner]);
      res.json(rows.map((r) => r.source));
    } catch (err) { next(err); }
  });

  // Marks made before they were saved on the server (kept in the browser) are copied up once.
  router.post("/done/import", async (req, res, next) => {
    try {
      const list = (Array.isArray(req.body?.sources) ? req.body.sources : []).map((c) => asText(c, 2000)).filter(Boolean).slice(0, 2000);
      if (list.length) await pool.query(`INSERT INTO ${T("done")} (owner, source) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [req.askOwner, list]);
      res.status(204).end();
    } catch (err) { next(err); }
  });

  return router;
}
