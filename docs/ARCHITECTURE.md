# IPL Auction Simulator — Architecture & Implementation Plan

## 1. Technology Stack & Key Decisions

| Layer | Choice | Reason |
|---|---|---|
| **Frontend** | Next.js (App Router), React, TypeScript | Full-stack React framework with strict TypeScript safety across client/server boundaries. |
| **Styling & UI** | Tailwind CSS + modular custom UI primitives | Clean broadcast-grade dark theme, responsive laptop-to-mobile grid, zero bloat. |
| **Backend** | Next.js Route Handlers (`app/api/**`) | Server-authoritative API routes validating every bid, RTM step, retention, and admin action. |
| **Database** | PostgreSQL (`supabase/migrations/0001_schema.sql`) | Runs on **Supabase PostgreSQL** in production (`DATABASE_URL` / Supabase) and **`@electric-sql/pglite`** (in-process PostgreSQL) locally so beginners can run and test immediately with zero database setup. |
| **Real-Time Sync** | Supabase Realtime (production) + Server-Sent Events (`/api/rooms/[code]/events`, local/fallback) | Broadcasts authoritative room snapshots immediately on every state transition without external paid services. |
| **AI Opponents** | Local deterministic/controlled-probabilistic heuristics in TypeScript | Zero external LLM API calls; personality-driven valuations, squad-need tracking, and fast resolution. |
| **Testing** | Vitest + multi-client API integration tests | Tests rules, purse/squad constraints, RTM flow, concurrency/locking, AI, and history. |
| **Deployment** | Vercel + Supabase | Single deployable Next.js app + hosted Supabase PostgreSQL. |

### Why Monetary Values Use Integer Lakhs
All monetary values (purses, base prices, bids, retention deductions, contract values) are stored as **integers in ₹ Lakhs** (e.g., `₹130 Crore = 13000`, `₹5 Lakh = 5`, `₹20 Lakh = 20`). This eliminates floating-point precision bugs (`0.1 + 0.2 !== 0.3`) in purse checks and bid increment math.

---

## 2. Server-Authoritative Multiplayer & Timer Architecture

Because serverless environments (like Vercel) do not guarantee persistent in-memory `setInterval` loops across requests:

1. **Database as Single Source of Truth**: Every active room stores `status`, `auction_phase`, `lot_version`, `phase_started_at`, `phase_expires_at`, `remaining_ms_on_pause`, `is_paused`, `current_player_index`, `current_bid_lakhs`, and `current_bidder_team_id` in PostgreSQL.
2. **Atomic Transactions (`SELECT ... FOR UPDATE`)**: Every mutation (`bid`, `skip`, `rtm`, `pause`, `resume`, `tick`, `end-early`) locks the `rooms` row inside a PostgreSQL transaction, checks `lot_version` / idempotency key / ownership / purse / squad limits, writes changes atomically, increments `lot_version`, and broadcasts the updated snapshot.
3. **Synchronized Countdowns**: Every server response includes `server_now_ms`. Clients compute `clockOffset = server_now_ms - Date.now()` and display `phase_expires_at - (Date.now() + clockOffset)`. Reconnecting clients reconstruct the exact countdown immediately.
4. **Idempotent Expiry (`POST /api/rooms/[code]/tick`)**: When the countdown reaches 0, clients notify `/tick`. Only the first transaction seeing `NOW() >= phase_expires_at` advances the state; concurrent `/tick` requests see the incremented `lot_version` and exit safely.
5. **Participant Authorization**: Joining or creating a room issues an `httpOnly` signed session cookie (plus per-room participant token) bound to `participant_id` and `room_id`. Server routes verify room membership, claimed franchise ownership, and `is_admin` from the session—never trusting client-supplied `teamId` or `purse`.

---

## 3. Auction State Machine

```
LOBBY
  │ (Admin starts; if year > 2008 & retentions allowed -> RETENTION, else -> ACTIVE)
  ▼
RETENTION (Optional pre-auction selection; skipped for 2008)
  │ (All human owners lock retentions / Admin starts auction -> AI retentions resolved)
  ▼
ACTIVE ──(Admin Pause)──▶ PAUSED (freezes remaining_ms_on_pause; Resume restores phase_expires_at)
  │
  ├─► BIDDING
  │     ├─ Valid human/AI bid -> update bidder/amount, reset timer, lot_version++
  │     ├─ All humans skipped -> server resolves AI bidding promptly
  │     ├─ Timer expires with 0 bids -> lot = UNSOLD -> next lot (or COMPLETED)
  │     └─ Timer expires with highest bidder B:
  │           ├─ Eligible Mega RTM team A exists -> RTM_ASK_ORIGINAL (18s)
  │           └─ Otherwise -> lot = SOLD to B -> next lot (or COMPLETED)
  │
  ├─► RTM_ASK_ORIGINAL (Team A: Yes / No)
  │     ├─ No / Timeout -> lot = SOLD to B at current_bid -> next lot
  │     └─ Yes -> RTM_COUNTER_BID (18s)
  │
  ├─► RTM_COUNTER_BID (Team B: 1 manual counter-bid > current_bid, or pass)
  │     └─ Counter-bid submitted / Pass / Timeout -> RTM_FINAL_MATCH (18s)
  │
  └─► RTM_FINAL_MATCH (Team A: Yes, match / No, decline)
        ├─ Yes -> lot = SOLD to A at counter_bid, consume 1 RTM card -> next lot
        └─ No / Timeout -> lot = SOLD to B at counter_bid, keep RTM card -> next lot
  │
  ▼ (Queue exhausted OR Admin End Auction Early -> AI squad completion runs)
COMPLETED
  │
  ├─► Admin clicks "Save to History" -> writes immutable view-only snapshot to saved_auction_history
  └─► Room closed / abandoned (heartbeat TTL expired without save) -> deleted cleanly
```

---

## 4. Verified IPL Auction Rules (Configurable Rules Engine)

Rules are stored in `src/config/auction-rules.ts` with source references and effective dates:

- **Fixed Game Purse**: **₹130 Crore (`13000` Lakhs)** for every franchise in every year and format.
- **Squad Constraints**: Min **18**, Max **25**, Max Overseas **8**.
- **Bid Increments** (Standard IPL 2025–2027 Cycle):
  - `< ₹1 Cr` (`< 100L`): **+₹5 Lakh**
  - `₹1 Cr to < ₹2 Cr` (`100L–199L`): **+₹10 Lakh**
  - `₹2 Cr to < ₹5 Cr` (`200L–499L`): **+₹20 Lakh**
  - `>= ₹5 Cr` (`>= 500L`): **+₹25 Lakh**
- **Mega Auction (2025–2027 Verified Framework)**:
  - Max combined retentions + RTM cards: **6** (max **5** capped, max **2** uncapped).
  - Capped retention deductions: `[1800, 1400, 1100, 1800, 1400]` Lakhs (₹18, ₹14, ₹11, ₹18, ₹14 Cr).
  - Uncapped retention deduction: `400` Lakhs (₹4 Cr) each.
  - Marquee set presented first; RTM enabled with exact 3-step counter-bid flow.
- **Mini Auction (2025–2027 Verified Framework)**:
  - No RTM (`rtmEnabled: false`), no Mega marquee set (`marqueeSetEnabled: false`), no Mega slabs.
  - Retained players keep their verified previous contract value (or documented estimate if missing), deducted once from the ₹130 Cr purse.

---

## 5. Historical Data Strategy (2008–2026)

1. **Franchises by Year**: Exact historical participation & naming (e.g., Deccan Chargers 2008–2012, Kochi Tuskers Kerala 2011, Pune Warriors India 2011–2013, Rising Pune Supergiants/Supergiant 2016–2017, Gujarat Lions 2016–2017, Delhi Daredevils->Capitals, Kings XI Punjab->Punjab Kings, RCB Bangalore->Bengaluru, GT & LSG from 2022) plus franchise lineage IDs so previous-season squad lookup survives renames.
2. **Auction Pools (2008–2026)**: Extracted via structured ETL (`scripts/build_historical_data.py`) from Wikipedia `List of <YEAR> Indian Premier League personnel changes` (2009–2026) and `2008 Indian Premier League` records, cross-referenced with official auction datasets for unsold players and base prices. Every record carries `data_source` and `verification_status` (`verified`, `recovered`, `estimated`).
3. **Previous-Season Squads**: Stored separately in `previous_season_squads` (season `Y-1` roster + retained/sold/replacement records + Cricsheet roster verification). Empty for `2008` and expansion debuts.
4. **Validation**: `scripts/validate-historical-data.ts` verifies zero duplicates, valid franchise-year links, valid roles/nationalities, valid base prices, ordering, and squad separation.

---

## 6. Eight-Phase Development Plan

1. **Phase 1 — Research & Architecture** *(Current)*: Rules research, DB schema, state machine, data-source strategy.
2. **Phase 2 — Foundation**: Next.js + Tailwind + Vitest + PostgreSQL/PGlite setup, landing page, room create/join/lobby, franchise claiming.
3. **Phase 3 — Historical Data**: 2008–2026 franchises, auction pools, previous-season squads, retention salaries, validation script.
4. **Phase 4 — Auction Engine**: Configurable rules engine, retention deductions, bid increments, 3-step RTM, purse & squad constraints.
5. **Phase 5 — Multiplayer**: Atomic DB transactions, Realtime/SSE broadcast, server-authoritative timers, pause/resume, reconnection, heartbeat cleanup.
6. **Phase 6 — Computer Opponents**: Heuristic AI with varied personalities, valuation bounds, instant all-human-skip resolution, early-end squad completion.
7. **Phase 7 — Results & History**: Final results page, explicit save to view-only Auction History, abandoned room cleanup.
8. **Phase 8 — Testing & Deployment**: Full automated test suite, multi-session verification, mobile responsiveness check, Vercel + Supabase deployment guide.
