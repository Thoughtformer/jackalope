# Allocation Map Snapshot

## Current status

The allocation map is loaded by `src/allocation.mjs` from `src/allocation-data.json`. The snapshot date is **2026-11-26**. It is editorial source material, not live telemetry, and its ratings and plan/model assumptions must be verified before becoming automatic dispatch rules.

Providers represented: ChatGPT Plus, Google AI Pro, Claude Free, and Grok Free.

Rating key: TOP = best in the stack; STRONG = reliable; FAIR = usable but not preferred; WEAK = avoid if possible; NONE = unavailable. Edge key: CLEAR, SLIGHT, EVEN. Model tiers: FRONTIER, STRONG, LIGHT.

## Capability heatmap

| Capability | ChatGPT Plus | Google AI Pro | Claude Free | Grok Free | Best pick |
|---|---|---|---|---|---|
| Market and competitor research | STRONG (Deep Research) | TOP (Deep Research, Neon) | FAIR (web search, capped) | FAIR (fast, shallow) | Gemini |
| Live trends and social sentiment | FAIR | STRONG (search grounding) | WEAK | TOP (X + web search) | Grok |
| Long-document / repo analysis | STRONG | TOP (1M-token context) | STRONG (~200K context) | WEAK | Gemini |
| Architecture and system design | STRONG (Sol) | TOP (Neon) | STRONG (strong critic) | WEAK | Gemini |
| Strategy and planning | STRONG | STRONG | STRONG | FAIR | Any (even) |
| Full-stack agentic build | TOP (Codex, Sol) | TOP (Antigravity, Neon) | FAIR (chat only, no agent) | WEAK | Codex (cost) / Neon |
| Code review and debugging | STRONG | STRONG | STRONG | WEAK | Any (even) |
| Frontend, web and animation code | STRONG (Codex) | TOP (Antigravity) | STRONG (Artifacts preview) | WEAK | Gemini |
| Security testing (authorized, defensive) | STRONG (Codex + Sol) | TOP (Neon, vendor-reported) | FAIR (cyber may reroute) | WEAK | Gemini |
| UI/UX design and prototyping | STRONG (Images) | TOP (Neon + Nano Banana) | STRONG (Artifacts clickable) | WEAK | Gemini |
| Logos and text inside images | TOP (Images) | STRONG (Nano Banana) | WEAK (SVG code only) | WEAK (Imagine paid) | ChatGPT |
| Concept art and photoreal imagery | STRONG | TOP (Nano Banana) | NONE | WEAK (Imagine paid) | Gemini |
| Video and motion graphics | NONE | TOP (Flow, Omni Flash) | NONE | NONE (paid only) | Gemini |
| Writing and editing | STRONG | STRONG (Notebook for sources) | TOP (Sonnet 5.5) | FAIR | Claude |
| Average capability (0–4) | 2.9 | 3.6 | 2.1 | 1.4 | Breadth, not value |
| Usage headroom | STRONG (metered Codex pool) | STRONG (several pools) | WEAK (tight caps) | WEAK (capped) | How long work can continue |

## Resource roles

| Resource | Role | Best at | Limits |
|---|---|---|---|
| ChatGPT Plus | BUILD ENGINE + text-heavy images | Codex coding, image/logo work, planning | Metered Codex/Work pool; images consume quota faster; no reliable video |
| Google AI Pro | RESEARCH + DESIGN HUB; second build engine | Research, long context, images, video, Antigravity | Neon lead is partly vendor-reported; task cost and 5-hour/weekly quotas |
| Claude Free | REVIEWER + WRITER | Writing, code review, reasoning, Artifacts prototypes | Tight 5-hour message caps; no agentic coding |
| Grok Free | LIVE-PULSE SCOUT | X/web trends and sentiment | Capped lightweight model; no free image/video |

## Task preferences

| Task | Primary | Edge | Backup / second opinion |
|---|---|---|---|
| Market and competitor research | Gemini Deep Research (Neon) | CLEAR | Grok live sentiment; ChatGPT Deep Research |
| Live trends and social sentiment | Grok | CLEAR | Gemini |
| Video and motion graphics | Google Flow | CLEAR | None |
| Architecture and system design | Gemini Neon | SLIGHT | Claude; ChatGPT Sol |
| Product strategy and planning | ChatGPT Sol | EVEN | Claude |
| Full-stack build | Codex 6.2 Sol | SLIGHT | Antigravity Neon |
| Code review and debugging | Claude Sonnet 5.5 | EVEN | Codex or Neon |
| UI/UX and interface design | Gemini Neon + Nano Banana | SLIGHT | Claude Artifacts; ChatGPT Images |
| Web development and animation code | Gemini Neon in Antigravity | SLIGHT | Claude Artifacts; Codex |
| Image and logo generation | ChatGPT Images | SLIGHT | Nano Banana |
| Writing and content | Claude Sonnet 5.5 | SLIGHT | ChatGPT Sol; Gemini Notebook |
| Security testing | Gemini Neon + Codex defensive review | SLIGHT | Claude threat modeling |

## Model ladder

| Model | Provider | Tier | Access | Best use |
|---|---|---|---|---|
| GPT-6.2 Astra | ChatGPT Plus | FRONTIER | Codex and Work; metered | Hard coding problems |
| GPT-6.2 Sol | ChatGPT Plus | STRONG | Codex and Work | Everyday build work |
| GPT-5.6 Sol | ChatGPT Plus | STRONG | Plain Chat | Planning, writing, Q&A, images |
| Gemini 4 Neon | Google AI Pro | FRONTIER | App and Antigravity | Research, architecture, build, security review |
| Gemini 4 Hydrogen | Google AI Pro | LIGHT | App | Quick tasks and drafts |
| Claude Sonnet 5.5 | Claude Free | STRONG | Chat and Artifacts | Review, writing, prototypes |
| Claude Haiku 5.5 | Claude Free | LIGHT | Chat | Quick edits and checks |
| Grok free model | Grok Free | LIGHT | Chat, web + X | Live pulse |

## Recommended role/workflow use

Use this document as a human- or agent-readable reference for role assignment, skill selection, and workflow design. A role should declare capability needed, access mode, provider preference, model/effort, quota policy, and verification responsibility. The map should suggest candidates; live discovery, account entitlement, current quota, task access, and explicit user pins must win when they disagree.

Suggested sequence: research with Gemini and Grok; architecture with Gemini and a Claude critique; design with Nano Banana or ChatGPT Images plus Claude Artifacts; volume build with Codex; review and defensive checks with Claude, Neon, and Codex; launch writing with Claude, logos with ChatGPT Images, and video with Flow.
