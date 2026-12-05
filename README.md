# Cricket Auction Room — Multiplayer IPL Auction Simulator (2008–2026)

A full-stack, server-authoritative multiplayer franchise cricket auction simulator built with **Next.js (App Router, React, TypeScript)**, **Tailwind CSS**, **PostgreSQL (Supabase / PGlite)**, and **Vitest**.

> **Disclaimer:** This is an unofficial private fan entertainment simulator. It is not affiliated with the BCCI or IPL.

---

## Core Features

- **Private Multiplayer Rooms**: Create a room with a unique 6-character invite code. Friends join from separate devices; unclaimed franchises become computer-controlled. No public room discovery, no late joining after start, and no spectator mode.
- **2008–2026 Historical Seasons**: Participating franchises and historical names match the exact year (e.g., *Deccan Chargers*, *Kochi Tuskers Kerala*, *Pune Warriors India*, *Rising Pune Supergiant(s)*, *Gujarat Lions*, *Delhi Daredevils → Capitals*, *Kings XI → Punjab Kings*, *Bangalore → Bengaluru*, *Gujarat Titans* & *Lucknow Super Giants* from 2022).
- **Independent Rules Engine (`src/config/auction-rules.ts`)**: Select any year (`2008–2026`) paired freely with either **Mini Auction** or **Mega Auction** rules:
  - Fixed **₹130 Crore** starting purse across all years and formats.
  - Squad limits: **18–25** players, max **8 overseas**.
  - Official IPL bid increment slabs (`< ₹1 Cr`: `+₹5L`, `₹1–2 Cr`: `+₹10L`, `₹2–5 Cr`: `+₹20L`, `>= ₹5 Cr`: `+₹25L`).
  - **Mega Auction**: Up to 6 retentions/RTMs (max 5 capped, max 2 uncapped), capped slabs (`₹18, ₹14, ₹11, ₹18, ₹14 Cr`), uncapped `₹4 Cr`, Marquee set first, and the exact 3-step RTM counter-bid flow.
  - **Mini Auction**: No RTM, no Mega marquee set, contract-value retentions from previous-season squads.
- **Strategic Local AI Opponents (`src/lib/ai-engine.ts`)**: Zero external LLM APIs. Five varied personalities (`CONSERVATIVE`, `AGGRESSIVE`, `BALANCED`, `SPECIALIST`, `OPPORTUNISTIC`) that respect purse, role gaps, overseas limits, and prompt AI-only resolution when all humans skip.
- **Results & View-Only Auction History**: Explicit admin save archives final squads, prices, and statistics to view-only History; unsaved rooms expire automatically.

---

## Quick Start (Local Development — Zero External DB Setup Required)

By default, when `DATABASE_URL` is not set, the app runs an in-process **PostgreSQL** engine (`@electric-sql/pglite`) stored in `.data/pglite/` and broadcasts real-time updates via Server-Sent Events (`/api/rooms/[code]/events`).

```bash
# 1. Install dependencies
npm install

# 2. (Optional) Rebuild & validate historical 2008-2026 dataset
python scripts/build_historical_data.py
npm run validate:data

# 3. Run automated test suite
npm test

# 4. Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser. Open a second browser/incognito window to test multiplayer with a friend or locally!

---

## Production Deployment (Supabase PostgreSQL + Vercel)

1. **Create a Supabase Project**:
   - Open Supabase SQL Editor and run [`supabase/migrations/0001_schema.sql`](supabase/migrations/0001_schema.sql).
2. **Configure Environment Variables** (see `.env.example`):
   - `DATABASE_URL`: Supabase PostgreSQL connection string (Transaction/Session pooler URI).
   - `NEXT_PUBLIC_SUPABASE_URL`: Your Supabase project URL.
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`: Your Supabase anon public key.
   - `SUPABASE_SERVICE_ROLE_KEY`: Your Supabase service-role key (server-only, never exposed to client).
   - `SESSION_SECRET`: A strong random 32+ character string for signing participant room cookies.
3. **Deploy to Vercel**:
   - Import the Git repository in Vercel, add the environment variables above, and deploy.
   - The app automatically seeds historical data on first server boot if `historical_seasons` is empty.
