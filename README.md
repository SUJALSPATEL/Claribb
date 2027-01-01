# Claribb.AI — Multi-Agent Research Intelligence

**Collaborative AI Research Workspace & Network**

🌐 **[Visit Live Website](https://claribb-ai.vercel.app/)**

### Landing Page
![Claribb.AI Landing Page](./public/Landing%20Page.png)

### Dashboard
![Claribb.AI Dashboard](./public/Dashboard.png)

### Discover
![Claribb.AI Discover](./public/Discover.png)

### Collaboration
![Claribb.AI Collaboration](./public/Collab.png)

🎬 **[Watch Demo Video](https://drive.google.com/file/d/1uDnGTOHsN6e65ROc4-BPSzwYsmc-TOee/view?usp=sharing)**

Claribb.AI is a persistent, memory-driven AI research workspace that **remembers everything** across sessions, surfaces relevant context automatically, and runs a team of 5 specialized agents on your questions.

> _The AI that never forgets your research._

---

## 🧠 What Claribb.AI does

| Feature | Description |
|---|---|
| **Persistent Semantic Memory** | Answers, notes and web pages are chunked, embedded with Cohere `embed-multilingual-v3.0` (English, Hindi, Hinglish and more), and stored in pgvector. Relevant memories are retrieved for every question. |
| **5-Agent Orchestration** | Recall runs first; Explorer, Critique, Connector and Conflict Detector then run in parallel when they have something to work with |
| **Session Continuity** | Conversations are saved as you go. Ending a session summarizes it, and its open questions carry forward to the next one. |
| **Knowledge Graph** | Concepts and relationships are auto-extracted and visualized in an interactive React Flow graph |
| **Research Digests** | Proactive AI insights: new connections, detected gaps, open questions |
| **Streaming Responses** | Real-time SSE streaming with per-agent status indicators |
| **Collab Servers** | Real-time collaborative research rooms with live chat + Claribb.AI group AI assistance |

---

## 🏗 Architecture

```
User message ── saved to the session first
    │
    ▼
Recall (pgvector similarity search)
    │
    ▼  in parallel
Explorer · Critique · Connector · Conflict Detector
    │
    ▼
Groq chat model with the combined context ── SSE stream ──▶ browser
    │
    ▼  before the stream closes
Save the answer · store it as memory · update the knowledge graph
```

The last two steps can be switched off in Settings. The interface reports what was actually stored.

---

## ⚡ Tech Stack

- **Frontend**: Next.js 15 (App Router), React 19, Framer Motion, React Flow
- **Backend**: Next.js API Routes (Node.js runtime), Server-Sent Events
- **Chat and agents**: Groq, model set by `GROQ_MODEL` (default `openai/gpt-oss-20b`)
- **Embeddings**: Cohere `embed-multilingual-v3.0`
- **Database**: Supabase (PostgreSQL + pgvector + RLS + Realtime)
- **Auth**: Supabase Auth
- **Styling**: Custom CSS variables (dark theme)

---

## 🚀 Setup

### 1. Install dependencies
```bash
npm install
```

### 2. Set up environment variables
```bash
cp .env.example .env.local
```

Fill in the Supabase, Groq and Cohere keys; the file explains the optional ones. The contact form needs the `SMTP_*` values and delivers to `CONTACT_EMAIL`. For Gmail, use an app password.

### 3. Set up the Supabase database
1. Create a project at [supabase.com](https://supabase.com)
2. Run `supabase/complete_setup.sql` in the **SQL Editor**

That one file creates everything: the pgvector extension, tables, functions, row level security, triggers and Realtime. It can be run again safely, and **it is also the migration for databases created with an earlier version**: it converts the old text `embedding` column and replaces the recursive policies that broke live chat. The other files in `supabase/` are kept for reference.

After upgrading an existing database, embed the stored memories again. Until then, older ones are not found by memory search:

```bash
npm run memories:reembed -- --dry-run   # count only
npm run memories:reembed
```

There is deliberately no HTTP endpoint for database setup.

### 4. Run locally
```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000)

### 5. Checks
```bash
npm run lint
npm run typecheck
npm test
npm run build
```

The tests need no keys or network. They run the SQL files and the API routes against an in-process Postgres with pgvector. CI runs the same four checks.

### Optional: demo account
`POST /api/demo-login` signs visitors in to a shared demo account. It is off by default. To use it, create an account, run `npm run demo:rotate -- <email>`, and set `DEMO_LOGIN_ENABLED=true` and `DEMO_USER_ID`. The demo account cannot delete projects, change settings, or use collab servers.

---

## 🗺 Routes

| Route | Description |
|---|---|
| `/` | Landing page |
| `/auth` | Sign in / Sign up |
| `/dashboard` | Project overview + stats |
| `/dashboard/workspace/[projectId]` | Research chat workspace |
| `/dashboard/graph/[projectId]` | Knowledge graph visualization |
| `/dashboard/collab` | Collaborative research servers |
| `/dashboard/settings` | User settings |

---

## 🔌 API Routes

Every route requires a signed-in user and checks ownership or membership, except those marked public. AI features share a per-user allowance of 20 requests a minute and 300 a day.

| Endpoint | Method | Description |
|---|---|---|
| `/api/chat` | POST | Streaming chat with agent orchestration |
| `/api/memory` | GET/POST | Memory search; add a note or web page |
| `/api/projects` | GET/POST/DELETE | Projects |
| `/api/projects/metrics` | GET | Memory, session and concept counts, and the depth score |
| `/api/sessions` | GET/POST/PUT/PATCH | List, open or resume, save messages, end with a summary |
| `/api/graph`, `/api/graph/node` | GET | Knowledge graph, and details of one concept |
| `/api/digest` | GET/POST | Research digest |
| `/api/deep-research` | POST | Multi-step web research (5 an hour, 15 a day) |
| `/api/brief`, `/api/hypotheses`, `/api/steelman`, `/api/serendipity` | POST | Research tools |
| `/api/evolution`, `/api/predict` | GET | Belief evolution and trajectory, from completed sessions |
| `/api/settings` | GET/PATCH | Profile and preferences |
| `/api/servers`, `/api/servers/join` | GET/POST/PATCH | Collab servers |
| `/api/servers/[serverId]/messages` | GET/POST | Message history (paginated) and sending |
| `/api/servers/[serverId]/chat` | POST | Group AI chat |
| `/api/chat-demo`, `/api/contact` | | Public, rate limited |
| `/api/discover` | GET | News by category or search (World News API); searches are rate limited |
| `/api/payments/*` | POST | Switched off, see [docs/PAYMENTS.md](docs/PAYMENTS.md) |

---

## 🤖 The 5 Agents

- **Recall** searches the project's memories by cosine similarity and returns up to 8 with a similarity of at least 0.40.
- **Explorer** searches the web (Tavily, or DuckDuckGo without a key) unless memory already covers the question well (similarity above 0.55).
- **Critique** identifies counterarguments, assumptions and knowledge gaps. Runs when **Critique Mode** is on.
- **Connector** looks for non-obvious links between your existing concepts.
- **Conflict Detector** compares closely related memories with new findings and points out contradictions.

The thresholds are in `src/lib/memory/thresholds.ts`.

---

## 💡 Core Philosophy

Built to solve the fragmented knowledge problem and connect AI researchers — a collaborative multi-agent system that compounds knowledge across research sessions. The core thesis: _every AI interaction should make the next one smarter, and collaboration should be seamless_.

Key innovations:
- **Compound memory**: the system gets more intelligent the more you use it
- **Session continuity**: open questions carry forward automatically
- **Parallel agents**: once memory is recalled, the other agents run at the same time
- **Knowledge graph auto-building**: concepts extracted from every conversation
- **Collaborative research**: real-time collab servers with group AI assistance
