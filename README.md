<div align="center">

<img src="assets/icon-192.png" alt="LifeOS mark" width="92" height="92">

# LifeOS

**A local-first life command center for people with too many lives.**

[![Static](https://img.shields.io/badge/frontend-100%25%20static-0D0D0D?style=flat-square)](#)
[![Backend](https://img.shields.io/badge/backend-zero-FF4D4D?style=flat-square)](#)
[![PWA](https://img.shields.io/badge/PWA-installable-D8FF3E?style=flat-square)](#)
[![AI](https://img.shields.io/badge/AI-keyless%20default-5BC8FF?style=flat-square)](#)
[![License](https://img.shields.io/badge/license-MIT-B48CFF?style=flat-square)](LICENSE)

<br>

> **Energy over clocks. Consequences over excuses. Data that never leaves your device.**

</div>

---

## What it is

LifeOS replaces rigid time-blocking with **fluid energy windows** — `peak`, `steady`, `low` — and binds them to a discipline ledger with real consequences. Miss core work and leisure locks. Clear the debt and you earn it back. An autonomous AI coach plans, reroutes, logs workouts and queues books, but every write is snapshot-backed and instantly undoable.

It ships as **two purpose-built interfaces**, not a squeezed responsive layout:

| View | Built for | Files |
| :--- | :--- | :--- |
| **Desktop Command Deck** | Deep-work sessions | `css/desktop.css` + `js/desktop-ui.js` |
| **Mobile Tactical View** | Gym, campus, on-the-go | `css/mobile.css` + `js/mobile-ui.js` |

> [!NOTE]
> The header **UI preview toggle** forces either view on any viewport — you can inspect the Mobile Tactical View from a laptop.

---

## Feature map

| Domain | What you get |
| :--- | :--- |
| ⚡ **Execution** | Energy-matched block queue, 1-tap reroute, defer-to-tomorrow overflow |
| 📉 **Discipline** | Point ledger, streak resets, debt, leisure lockout with sarcastic coach copy |
| 🎓 **Academics** | Roadmap tree editor, milestone checkpoints, exam-deadline pressure |
| 🏋️ **Training** | Custom exercise categories, stepper logging, set history |
| 📚 **Reading** | Optimistic entry, Google Books + Open Library enrichment, Arabic support |
| 💼 **Career** | Certification and portfolio paths with deadline-aware block linking |
| 🌱 **Growth / Community** | Habit-style recovery tasks and deadline-driven deliverables |
| 🤖 **Coach** | BYOK Groq / Gemini / OpenRouter **or** keyless Pollinations default, 5-turn tool loop, undo |

---

## Architecture at a glance

```mermaid
flowchart LR
    A[index.html + PWA shell] --> B[app.js<br/>router + undo stack]
    B --> C[store.js<br/>IndexedDB + localStorage]
    B --> D[desktop-ui.js]
    B --> E[mobile-ui.js]
    B --> F[ai-adapter.js]
    F --> G[tools.js<br/>6 JSON-Schema tools]
    F --> H[Pollinations / Groq / Gemini / OpenRouter]
    C --> I[discipline.js<br/>lockout + reroute]
    C --> J[books-api.js<br/>Google Books + Open Library]
    B --> K[audio-fx.js<br/>Web Audio + GSAP + confetti]
```

<details>
<summary><b>Repository layout</b></summary>

```text
/
├── index.html            manifest.json            sw.js
├── assets/               icon-192.png             icon-512.png
├── css/                  tokens.css               desktop.css              mobile.css
└── js/                   app.js                   store.js                 discipline.js
                          ai-adapter.js            tools.js                 books-api.js
                          audio-fx.js              desktop-ui.js            mobile-ui.js
```

</details>

---

## Run it

No npm, no build step, no backend. ES modules require HTTP — `file://` will not work.

```bash
python -m http.server 3000 --bind 127.0.0.1
# open http://127.0.0.1:3000
```

> [!IMPORTANT]
> Use **`127.0.0.1`**, not `localhost`. Pollinations' free API treats `http://localhost:` origins as bot traffic and asks for a Turnstile token. Any other origin — `127.0.0.1`, GitHub Pages, Netlify, Cloudflare Pages — works keylessly.

Deploy the folder as-is to any static host. The Service Worker caches the shell for offline use.

---

## First launch

The app seeds a sample ENSA Safi student day: **8 energy blocks, 3 roadmaps, 5 exercises and 2 books**. A new day inherits the previous day's non-missed blocks as pending templates.

1. Pick your energy level in the top bar.
2. Hit **Reroute Day** — it re-ranks pending work by deadline → weight → energy match, then pushes Low-energy overflow to tomorrow.
3. Open the coach and try **Plan Day**. It runs fully autonomously; every change is undoable.
4. Miss two core blocks and watch leisure lock itself. Complete core work or a recovery task to buy it back.

> [!TIP]
> The coach never repeats itself the same way twice — completions, misses, lockouts, unlocks and reroutes each rotate through a set of sarcastic one-liners.

---

## AI coach

**Default:** Pollinations `openai-fast` (no key, no signup, rate-limited to roughly one request / 45s). The app waits out `Retry-After` automatically during multi-turn tool loops.

Switch providers any time in **AI SETTINGS / BYOK** at the bottom of the dock:

| Provider | Auth | Default model | Selection |
| :--- | :--- | :--- | :--- |
| Pollinations | None | `openai-fast` | Free text (works out of the box) |
| Groq | BYOK | `openai/gpt-oss-120b` | Validated dropdown |
| Gemini | BYOK | `gemini-3.8-flash` | Validated dropdown |
| OpenRouter | BYOK | `meta-llama/llama-3.3-70b-instruct` | Dropdown + **live catalog refresh** |

> [!NOTE]
> Groq's `llama-3.1-8b-instant` and `llama-3.3-70b-versatile` IDs are now Enterprise-only on free keys. The default uses `openai/gpt-oss-120b`, which is currently available and tool-capable. Stale hand-typed model IDs are migrated to the default on load.

The right dock has a top switch between **AI COACH** and **MANUAL ENTRY** — the latter offers instant block/path/lift/book forms. The mobile drawer has the same **AI COACH / MANUAL BUILD** switch.

---

## Shortcuts & controls

| Combo | Action |
| :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> | Undo last mutation |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> | Redo |
| <kbd>Ctrl</kbd> + <kbd>Y</kbd> | Redo |
| Header **UI** button | Cycle `auto → desktop → mobile` |
| Header **SND** / **MOTION** | Toggle synthesized audio / reduced motion |

---

## Privacy & backups

- All domain data lives in IndexedDB (`LifeCommandDB` v1); settings live in `localStorage`.
- API keys are **never** included in JSON exports.
- **EXPORT / IMPORT** performs a validated, atomic full-snapshot restore.
- Undo keeps 15 pre-mutation snapshots, including AI tool batches.

---

## License

[MIT](LICENSE) © 2026 LifeOS contributors. Do something irresponsible with it.
