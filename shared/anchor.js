// Anchoring for "circle to ask" doubts on note text. A doubt is attached to a stretch of a note's
// plain text two ways (like the W3C Web Annotation selectors): by character offsets, and by the
// quoted text plus a little text either side. If the note changes, the quote is searched for again;
// if it can't be found, the doubt is "detached" instead of silently lost.
// Plain functions, no DOM, so the server tests can check them too.

const CONTEXT = 32;
const isWord = (c) => !!c && /[\p{L}\p{N}'’_-]/u.test(c);

export function makeAnchor(text, start, end) {
  return {
    start,
    end,
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
  };
}

// Grow a range to whole words and drop surrounding spaces, so a sloppy circle or selection
// "the KV cac" becomes "the KV cache".
export function snapToWords(text, start, end) {
  start = Math.max(0, Math.min(start, text.length));
  end = Math.max(start, Math.min(end, text.length));
  while (start > 0 && isWord(text[start - 1]) && isWord(text[start])) start--;
  while (end < text.length && isWord(text[end - 1]) && isWord(text[end])) end++;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return [start, end];
}

const commonTail = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; };
const commonHead = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; };

// Where the anchor sits in the current text: { start, end }, or null if the quote is gone.
export function reanchor(text, a) {
  if (!a?.quote) return null;
  if (text.slice(a.start, a.end) === a.quote) return { start: a.start, end: a.end };
  let best = null, bestScore = -Infinity;
  for (let i = text.indexOf(a.quote); i >= 0; i = text.indexOf(a.quote, i + 1)) {
    const fit = commonTail(text.slice(Math.max(0, i - CONTEXT), i), a.prefix ?? "")
      + commonHead(text.slice(i + a.quote.length, i + a.quote.length + CONTEXT), a.suffix ?? "");
    const score = fit * 10 - Math.abs(i - a.start) / 1000; // context first, then nearest to the old spot
    if (score > bestScore) { bestScore = score; best = { start: i, end: i + a.quote.length }; }
  }
  return best;
}

// Split text into runs, each listing the ids of the ranges covering it (for drawing marks).
export function segments(text, ranges) {
  const cuts = new Set([0, text.length]);
  for (const r of ranges) { cuts.add(r.start); cuts.add(r.end); }
  const points = [...cuts].filter((n) => n >= 0 && n <= text.length).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const from = points[i], to = points[i + 1];
    if (from === to) continue;
    out.push({ from, to, ids: ranges.filter((r) => r.start <= from && r.end >= to).map((r) => r.id) });
  }
  return out;
}
