# circle-to-ask

![Circling a word, asking about it, then circling part of the answer to go off on a tangent](https://raw.githubusercontent.com/Abhinav-git1/circle-to-ask/main/docs/demo.gif)

**[Try it live →](https://abhinav-portfolio-5nxx.onrender.com/circle/)** No sign-in; 10 questions a day. The first visit can take about 30 seconds while the free server wakes up.

Mark part of a text by highlighting it, or by holding the mouse still and drawing a circle or underline. Then ask an LLM about just that part. Mark part of the answer to go off on a tangent, or ask follow-ups. Everything is kept in one study session per day, with a sidebar like a chat app's. You can talk instead of typing, and have answers read aloud.

- **Server:** an Express router, with Postgres for storage. Answers come from Google's Gemini API on the free tier.
- **Browser:** React components.
- **Voice:** uses the browser's own speech features, so there is nothing to pay for.

## Use it in another project

Install it straight from GitHub, along with its peers:

```sh
npm install github:Abhinav-git1/circle-to-ask express express-rate-limit pg react
```

The React parts are plain `.jsx` source, so the app's bundler (Vite, Next.js, webpack with Babel) compiles them like its own files.

### Server

```js
import { createAskRouter } from "circle-to-ask/server";

app.use(express.json());
app.use("/api/ask", createAskRouter({
  pool,                                   // a pg Pool; tables are created on first use (prefix "ask_")
  resolveSource: async (id) => {          // the text a mark was made on, looked up by your own id
    const doc = await getDoc(id);
    return doc && { title: doc.title, text: doc.body };
  },
  isAllowed: (req) => !!req.user,         // who may use it (every question costs a Gemini call)
  ownerOf: (req) => req.user.id,          // whose doubts and sessions these are
  purpose: "You help someone study their lecture notes.", // optional: who the model is helping
}));
```

Environment:

- `GEMINI_API_KEY`: required. Get a free key at aistudio.google.com.
- `GEMINI_MODEL`: optional. Defaults to `gemini-3.5-flash-lite`, which is free.
- `ASK_DAILY_LIMIT`: optional. The maximum number of questions a day; defaults to 200.

Free-tier limits apply to the whole Google project. Google may use free-tier prompts to improve its models.

### Browser

```jsx
import { useAsk, Markable, Thread, SessionsSidebar, SessionView, AllDoubts } from "circle-to-ask/client";
import "circle-to-ask/client/styles.css";

const ask = useAsk("/api/ask");
const [thread, setThread] = useState(null);

<Markable text={doc.body} marks={ask.bySource.get(doc.id)} target={{ source: doc.id }}
          api={ask} onOpen={(d) => setThread(d.id)} list />
{thread && <Thread api={ask} id={thread} onNavigate={setThread} onClose={() => setThread(null)}
                   describe={(id) => ({ title: titleOf(id), open: () => goTo(id) })} />}
<SessionsSidebar api={ask} current={day} onPick={setDay} />
<SessionView api={ask} current={day} describe={describe} onOpenThread={setThread} />
```

- `describe(sourceId)` returns `{ title, open?(doubtId) }`, so the panels can name a text and link back to it.
- `ask.done`, `ask.setDone(id, on)` and `ask.opened(id)` record what was read and finished. Both show up in the day's session.
- If your bundler can end up with two copies of React (as with workspaces or `npm link`), set `resolve.dedupe: ["react", "react-dom"]` in Vite.

**Theming.** Set the `--cta-*` CSS variables listed at the top of `client/styles.css`.

## How it works

- **Remembering where a mark was.** A mark is saved as character offsets plus the quoted words and a little text on either side (`shared/anchor.js`). If the text is edited, the mark finds its words again. If the words are gone, it shows as "detached" rather than pointing at the wrong place.
- **Context for each answer.** The model remembers nothing between calls, so the server rebuilds the context every time. That context is:
  - the source text with the marked part bracketed;
  - every question and answer on the path down to this one (one recursive SQL query over `parent_id`);
  - the follow-ups asked along the way;
  - a few of your recent questions elsewhere.
- **The day's session.** The browser sends its own date (`YYYY-MM-DD`), so a new session starts at your midnight rather than the server's. The session gets a short name from what you asked, after the 1st, 3rd and 6th question, unless you rename it.
- **Kinds of question.** These are what the browser sends to `POST /doubts`:
  - `note`: a mark on a text;
  - `branch`: a mark on an answer (a tangent);
  - `followup`: another question about an answer;
  - `chat`: "ask anything".

  The answer streams back as server-sent events.

## License

MIT. See `LICENSE`.
