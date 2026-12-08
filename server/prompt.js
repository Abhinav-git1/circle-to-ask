// Builds what's sent to the model: the source text (if the thread started on one), the trail of
// questions that led here, then the new question. Pure functions, so they're easy to test.

export const INTENTS = {
  explain: "Explain this part from the ground up.",
  deeper: "Go deeper: what's underneath this, and what would an expert push on?",
  simpler: "Say this more simply, as if I'd never heard any of the terms.",
  wrong: "This looks wrong or confusing to me. Is it accurate? If not, what's right?",
  ask: "",
};

export const DEFAULT_PURPOSE = "You help someone study from their own notes.";

// How answers are written. Override with the `instructions` option.
export const DEFAULT_INSTRUCTIONS = `How to explain: lead with understanding, not definitions, so never open with "X is a…". Go: the problem → why it happens (the mechanism, the most important part) → what fixes it → a small concrete example with real numbers. Assume no background: if you use a term they might not know, explain it in a few plain words on the spot. Plain language, short paragraphs, no headings, no bullet lists unless they really help. Usually 80–200 words; go longer only when the question needs it. If the text or an earlier answer is wrong or misleading, say so plainly and give the correct version.`;

// Always added: answers are shown as plain text.
const PLAIN = "The answer is shown as plain text, so no Markdown or LaTeX: write powers and maths in words or plain characters, like 2 × 2 or 2^16, never $...$, ** or #.";

export const systemPrompt = (purpose = DEFAULT_PURPOSE, instructions = DEFAULT_INSTRUCTIONS) =>
  `${purpose} They ask about parts of a text, about parts of your earlier answers, or follow up on them, often going off on tangents. Answer the latest question; use the text and the trail of earlier questions for context, and don't repeat what earlier answers already explained, build on it.\n\n${instructions}\n\n${PLAIN}`;

const clip = (s, n) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const how = (g) => ({ circle: "circled", underline: "underlined", highlight: "highlighted" })[g] ?? "marked";
const marked = (text, a) => `${text.slice(0, a.start)}⟦${a.quote}⟧${text.slice(a.end)}`;

// source: { title, subtitle?, context?, text }: context is more of the page around the text (not marked)
// kind: note | branch | followup | chat
// trail: the thread from its first question down to the one being built on (oldest first)
export function buildPrompt({ source, sourceMark, trail = [], branchMark, kind, gesture, intent, question, earlier = [], elsewhere = [] }) {
  const parts = [];
  if (source) {
    parts.push(`<source>\nTitle: ${source.title}${source.subtitle ? `\n(${source.subtitle})` : ""}${source.context ? `\n\n<context>\n${source.context}\n</context>` : ""}\n\n<text>\n${sourceMark ? marked(source.text, sourceMark) : source.text}\n</text>\n</source>`);
  }
  if (earlier.length) {
    parts.push(`<earlier_questions_on_this_text>\n${earlier.map((d) => `- On "${d.anchor?.quote}" I asked: ${d.question}\n  You said: ${clip(d.answer, 600)}`).join("\n")}\n</earlier_questions_on_this_text>`);
  }
  if (trail.length) {
    const steps = trail.map((d, i) => {
      const last = i === trail.length - 1;
      const asked = d.kind === "note" ? `In the text I ${how(d.gesture)} "${d.anchor?.quote}" and asked: ${d.question}`
        : d.kind === "branch" ? `In your answer above I ${how(d.gesture)} "${d.anchor?.quote}" and asked: ${d.question}`
        : d.kind === "followup" ? `I followed up: ${d.question}`
        : `I asked: ${d.question}`;
      const said = last && branchMark ? marked(d.answer, branchMark) : clip(d.answer, last ? 4000 : 900);
      return `${i + 1}. ${asked}\n   You answered: ${said}`;
    });
    parts.push(`<trail_so_far>\n${steps.join("\n")}\n</trail_so_far>`);
  }
  if (elsewhere.length) {
    parts.push(`<other_things_i_was_confused_about>\n${elsewhere.map((d) => `- ${d.anchor?.quote ? `"${d.anchor.quote}": ` : ""}${d.question}`).join("\n")}\n</other_things_i_was_confused_about>`);
  }
  const what = kind === "note" ? `The part of the text I ${how(gesture)} is wrapped in ⟦ ⟧: "${sourceMark.quote}"`
    : kind === "branch" ? `In your last answer, the part I ${how(gesture)} is wrapped in ⟦ ⟧: "${branchMark.quote}". This is a tangent: answer about that part.`
    : kind === "followup" ? "This is a follow-up to your last answer."
    : "";
  parts.push([what, INTENTS[intent], question && `My question: ${question}`].filter(Boolean).join("\n"));
  return parts.join("\n\n");
}
