# Flath — Greek Lexical Engine

A high-precision vocabulary mastery tool for B1 Modern Greek learners, focused on intent and two-track recall (recognition + production).

Built with Next.js 16 (App Router), Supabase, and Tailwind CSS. Deployed on Vercel. Installable as a PWA on Android.

---

## Changelog

### Phase 4 — Duel, packs, and heat (2026-12)

- Duel claim rounds show a 10-second countdown after the first claim; an unanswered player is automatically recorded as “No Idea”.
- Heat is now a running per-word score instead of an average of recent button actions: Show more `+5`, Show less `-5`, favourite `+30`, and archive `-30`. Existing scores are preserved; updates use the RLS-scoped `adjust_word_heat` RPC in `sql/add_word_heat_rpc.sql`.
- Generated theme packs remain available, but pack-type labels such as “Theme Pack”, “Smart”, and “Static” are no longer shown. Practice selection describes ranking simply as “priority”.
- The revealed flashcard’s bottom controls use a narrow-screen layout that keeps the favourite and archive buttons evenly inset.

### Phase 3.7 — Inline action feedback (2026-06-30)

- **Progress page header**: replaced `← Back` text link with the standard white-bordered Dashboard button consistent with vault and packs pages.
- **No more success toasts**: removed all top-right success popups from high-frequency actions. Replaced with an inline green-tick button animation (~800ms). Affected actions: add word, mark-as-mistake (vault row + in-session drawer), vault remove/archive (row and batch), and all modal save buttons (edit word, batch edit, edit pack, import resolve/rename/merge). Error toasts remain.
- New `TickButton` component (`components/TickButton.tsx`): reusable `idle → pending → done → idle` button wrapper. Modal save buttons show the tick then close.
- Batch delete goes silent — row disappearance is the confirmation.

### Phase 3.6.2 — Progress page polish (2026-06-30)

- Chart x-axis dates formatted as `"15 Jun"` (was bare `MM-DD`); y-axis numeric label removed.
- Per-day hover tooltips on line chart and stacked bar chart.
- Struggling/forgetting word lists now have inline 👎/👍 review buttons recording real recognition attempts without entering a practice session.
- Theme pie chart and words-added stacked bar: themes beyond top 6 grouped into "Others".
- Section headings use greyed italic subtitles instead of inline `(30d)` labels.
- Home dashboard counters: `(7d)` suffix removed; "This week" header added above the grid. Zero-activity state shows "Let's get started".
- Bugfix: excluded a known June 2026 backfill date from words-added queries to prevent inflated counts.
- Duel W/L/T summary now shows last 30 days only (was all-time); subtitle updated to "Last 30 days".

### Phase 3.6.1 — Progress tracker bugfixes (prior)

- Fixed `avg_success_rate_prod/rec` display: dropped erroneous `* 100` (rates stored as 0-100, not 0-1).
- Fixed `buildStrugglingPool` / `buildForgettingPool` weight expressions to prevent negative weights on the 0-100 scale.
- Fixed PostgREST 1000-row cap on streak and attempt queries via RPC returning distinct dates.
- Fixed stacked bar chart label mismatch (`MM-DD` vs `MM/DD`).

### Phase 3.6 — Progress tracker (prior)

- `/progress` page with 30-day activity line chart, words-added stacked bar, struggling/forgetting word lists, theme pie, duel summary, and streak label.
- Vitest suite for `lib/progressStats.ts`.

---

## Features

- **Vault** — browse, add, edit, and archive your personal Greek word library. Import words via CSV (desktop only).
- **Practice** — spaced-repetition sessions with two tracks: recognition (Greek → French) and production (French → Greek). Mixed mode uses a dynamic modality randomizer: 70% Production baseline, adjusted each session by the delta between recent Production and Recognition failures (14-day window) so the weaker track always gets more cards.
- **Word Packs** — organise words into manual or smart (filter-based) packs. Start a practice session scoped to a pack.
- **Progress** — `/progress` page with 30-day activity charts, streak tracking, struggling/forgetting word lists with inline review buttons, theme breakdown pie, and duel summary.
- **Duel** — real-time multiplayer vocabulary battle. Two players race through shared words. Desktop only.
- **PWA** — installable from Chrome on Android via "Add to Home Screen". Runs fullscreen, no browser chrome.

---

## Surface model

One codebase, multiple surfaces. A `useSurface()` hook (`lib/surface.ts`) detects at runtime whether the user is on desktop, mobile browser, or installed PWA.

**Currently gated to desktop only:**
- Duel mode entry (`app/page.tsx`)
- CSV import (`app/vault/page.tsx`)
- Batch edit modal, per-row checkboxes, select-all (`app/vault/page.tsx`)
- Batch archive / batch delete (`app/vault/page.tsx`)
- Practice Selected button (`app/vault/page.tsx`)
- Vault filters: Success Rate, Review Count, Heat, Frequency Rank (`app/vault/page.tsx`)

**Currently mobile-only:**
- `#71B2F4` blue background on Word Packs and Vault pages

See `CLAUDE.md` for the full surface-gating rules and checklist for adding new features.

---

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16.2 (App Router, Turbopack) |
| Auth + DB | Supabase (Postgres + Row-Level Security) |
| Styling | Tailwind CSS v4 |
| Icons | Lucide React |
| Toasts | Sonner |
| CSV parsing | PapaParse |
| Hosting | Vercel (auto-deploy from `main`) |

---

## Local development

```bash
cd flath-app
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Environment variables

Create `flath-app/.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon-key>
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

`SUPABASE_SERVICE_ROLE_KEY` is server-only — never prefix it with `NEXT_PUBLIC_`. It's used by server actions that write across users (Duel feature).

---

## Database (Supabase)

### Key tables

| Table | Description |
|---|---|
| `words_dim` | Shared word reference. Greek text, French translation, POS, theme, frequency rank. |
| `user_word_settings` | Per-user word state: favourite, archived, success rates, interest score. |
| `attempts_history` | Raw attempt log per word per user per session. |
| `word_packs` | Manual and smart packs (filter-criteria JSON for smart packs). |
| `word_pack_items` | Many-to-many between packs and words. |
| `duels` | Active and completed duel sessions. |

### Part of speech (`part_of_speech`)

Controlled vocabulary — enforced by a CHECK constraint in `words_dim` and mirrored as `POS_VALUES` in `lib/normalize.ts`. Valid values:

| Value | Meaning |
|---|---|
| `Nom` | Noun |
| `Verbe` | Verb |
| `Adjectif` | Adjective |
| `Adverbe` | Adverb |
| `Pronom` | Pronoun |
| `Preposition` | Preposition |
| `Conjonction` | Conjunction |
| `Interjection` | Interjection |
| `Phrase` | Full sentence / expression |
| `Autre` | Other / fallback (default) |

Invalid or blank values are coerced to `Autre` on import. To audit current distribution in Supabase:

```sql
SELECT part_of_speech, COUNT(*) AS word_count
FROM words_dim
GROUP BY part_of_speech
ORDER BY word_count DESC;
```

### Row-Level Security

RLS is enabled on all tables. Standard policy: `auth.uid() = user_id` (or `author_id`). The `duels` table uses an OR-policy so both players can read the shared row. Server actions that need cross-user writes use the service-role key and bypass RLS.

SQL for duel policies: `sql/duels.sql`.

---

## Deployment (Vercel)

1. Import `btst-ai/flath` on vercel.com.
2. Set **Root Directory** to `flath-app`.
3. Add the three env vars above (mark `SUPABASE_SERVICE_ROLE_KEY` as server-only).
4. After first deploy, add the Vercel URL to Supabase → Auth → **Site URL** and **Redirect URLs**.

Auto-deploys on every push to `main`.

---

## PWA install (Android)

1. Open the Vercel URL in Chrome on Android.
2. Menu (⋮) → **Install app**.
3. Icon appears on home screen. Opens fullscreen.

Icons: `public/icon-192.png` and `public/icon-512.png`. Manifest: `app/manifest.webmanifest`.

---

## Project structure

```
flath-app/
├── app/
│   ├── actions/          # Server actions (Supabase writes, AI calls)
│   ├── duel/             # Duel lobby + game UI
│   ├── packs/            # Word Packs page
│   ├── practice/         # Practice session page
│   ├── progress/         # Progress tracker page
│   ├── vault/            # Vocabulary vault page
│   ├── layout.tsx        # Root layout (metadata, viewport, PWA tags)
│   ├── manifest.webmanifest
│   └── page.tsx          # Home / navigation hub
├── components/           # Shared UI components (modals, buttons, etc.)
├── hooks/                # useAddWord and other custom hooks
├── lib/
│   ├── sessionQueue.ts   # Word fetching, sorting, track assignment
│   ├── surface.ts        # useSurface() hook — desktop / mobile-web / pwa
│   └── supabase.ts       # Supabase client
├── public/               # Static assets (icons, anthems)
├── sql/                  # Reference SQL: reconstructed schema, RLS migrations, RPCs, duel policies
├── AGENTS.md             # Warning: Next.js 16 breaking changes
└── CLAUDE.md             # Surface-gating rules and coding discipline
```
