// Voice, using what the browser already has (free, no keys):
//  - MicButton: speak instead of typing. Words appear in the box as you talk. Chrome, Edge and
//    Safari support it; Firefox doesn't, so the button just doesn't show there.
//    (Chrome sends the audio to Google's speech service to turn it into text.)
//  - SpeakButton: reads an answer aloud with the system's voices.
import { useEffect, useRef, useState } from "react";

const Recognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
export const voiceSupport = { dictation: !!Recognition, readAloud: canSpeak };

// value/onChange: the text box it types into. Speech is added after what's already typed.
// onSend: optional. Saying "send it" (or "send") at the end submits.
export function MicButton({ value, onChange, onSend, lang, disabled, className = "" }) {
  const [on, setOn] = useState(false);
  const rec = useRef(null);
  const latest = useRef({ value, onChange, onSend });
  latest.current = { value, onChange, onSend };
  useEffect(() => () => rec.current?.abort(), []);
  if (!Recognition) return null;

  const start = () => {
    const r = new Recognition();
    r.lang = lang || navigator.language || "en-US";
    r.continuous = true;
    r.interimResults = true;
    const before = latest.current.value.trimEnd();
    let text = "";
    r.onresult = (e) => {
      text = [...e.results].map((x) => x[0].transcript).join("").trim();
      const said = text.replace(/[\s,.]*\bsend(?: it)?[.!]?$/i, "");
      latest.current.onChange(`${before}${before && said ? " " : ""}${said}`);
      const last = e.results[e.results.length - 1];
      if (last.isFinal && said !== text && latest.current.onSend) { r.stop(); setTimeout(() => latest.current.onSend(), 0); }
    };
    r.onerror = (e) => { if (e.error === "not-allowed") alert("The browser blocked the microphone. Allow it for this site to talk instead of typing."); };
    r.onend = () => { setOn(false); rec.current = null; };
    rec.current = r;
    r.start();
    setOn(true);
  };
  const stop = () => rec.current?.stop();

  return (
    <button type="button" className={`cta-mini cta-mic ${on ? "on" : ""} ${className}`} disabled={disabled}
            aria-pressed={on} aria-label={on ? "stop listening" : "speak your question"}
            title={on ? "Listening… press to stop" : `Talk instead of typing${onSend ? ` (say "send it" to ask)` : ""}`}
            onPointerDown={(e) => e.preventDefault()} onClick={on ? stop : start}>
      {on ? "● listening" : "🎤"}
    </button>
  );
}

let speaking = null; // only one thing reads aloud at a time
export function SpeakButton({ text, lang, className = "" }) {
  const [on, setOn] = useState(false);
  const mine = useRef(null);
  useEffect(() => () => { if (speaking === mine.current) speechSynthesis.cancel(); }, []);
  if (!canSpeak || !text) return null;
  const toggle = () => {
    if (on) { speechSynthesis.cancel(); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (lang) u.lang = lang;
    u.rate = 1.02;
    u.onend = u.onerror = () => { setOn(false); if (speaking === u) speaking = null; };
    mine.current = u;
    speaking = u;
    speechSynthesis.speak(u);
    setOn(true);
  };
  return (
    <button type="button" className={`cta-mini ${on ? "on" : ""} ${className}`} aria-pressed={on} onClick={toggle}
            title={on ? "Stop reading" : "Read this answer aloud"}>
      {on ? "■ stop" : "🔊 read aloud"}
    </button>
  );
}
