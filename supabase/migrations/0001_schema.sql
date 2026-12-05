-- IPL Auction Simulator — Normalized PostgreSQL Schema (Supabase & PGlite compatible)
-- All monetary amounts are stored as INTEGER in INR Lakhs (1 Crore = 100 Lakhs, 130 Cr = 13000 Lakhs).
-- Uses PostgreSQL 13+ built-in gen_random_uuid().

-- 1. Historical Franchises (canonical lineage + year-specific historical names)
CREATE TABLE IF NOT EXISTS historical_franchises (
    id TEXT PRIMARY KEY, -- e.g. 'DC_HYD' (Deccan Chargers), 'DC_DEL' (Daredevils/Capitals), 'CSK', 'MI'
    canonical_name TEXT NOT NULL,
    short_code TEXT NOT NULL,
    accent_hex TEXT NOT NULL DEFAULT '#38bdf8',
    founded_year INTEGER NOT NULL,
    defunct_year INTEGER
);

CREATE TABLE IF NOT EXISTS historical_season_franchises (
    id SERIAL PRIMARY KEY,
    season_year INTEGER NOT NULL CHECK (season_year BETWEEN 2008 AND 2026),
    franchise_id TEXT NOT NULL REFERENCES historical_franchises(id),
    display_name TEXT NOT NULL, -- Historical name for that specific year
    short_code TEXT NOT NULL,
    UNIQUE (season_year, franchise_id)
);

-- 2. Historical Seasons & Data Coverage Provenance
CREATE TABLE IF NOT EXISTS historical_seasons (
    season_year INTEGER PRIMARY KEY CHECK (season_year BETWEEN 2008 AND 2026),
    has_previous_season BOOLEAN NOT NULL DEFAULT TRUE,
    pool_coverage_status TEXT NOT NULL CHECK (pool_coverage_status IN ('complete', 'partial_unsold', 'sold_only')),
    source_summary TEXT NOT NULL,
    notes TEXT
);

-- 3. Master Players (stable IDs, never keyed by name alone)
CREATE TABLE IF NOT EXISTS historical_players (
    id TEXT PRIMARY KEY, -- stable slug/id e.g. 'virat-kohli'
    full_name TEXT NOT NULL,
    nationality TEXT NOT NULL,
    is_overseas BOOLEAN NOT NULL,
    primary_role TEXT NOT NULL CHECK (primary_role IN ('Batter', 'Bowler', 'All-Rounder', 'Wicketkeeper'))
);

-- 4. Historical Auction Pools (per auction year; separate from previous-season squads!)
CREATE TABLE IF NOT EXISTS historical_auction_pools (
    id TEXT PRIMARY KEY, -- e.g. '2014-yuvaraj-singh'
    season_year INTEGER NOT NULL REFERENCES historical_seasons(season_year),
    player_id TEXT NOT NULL REFERENCES historical_players(id),
    base_price_lakhs INTEGER NOT NULL CHECK (base_price_lakhs >= 0),
    is_capped BOOLEAN NOT NULL,
    is_marquee BOOLEAN NOT NULL DEFAULT FALSE,
    auction_set TEXT,
    auction_order INTEGER NOT NULL,
    previous_franchise_id TEXT REFERENCES historical_franchises(id),
    historical_outcome TEXT NOT NULL CHECK (historical_outcome IN ('sold', 'unsold', 'withdrawn', 'unknown')),
    historical_sold_price_lakhs INTEGER,
    data_source TEXT NOT NULL,
    verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'recovered', 'estimated')),
    UNIQUE (season_year, player_id)
);

CREATE INDEX IF NOT EXISTS idx_auction_pools_year_order ON historical_auction_pools(season_year, auction_order);

-- 5. Previous-Season Franchise Squads (for Retention & RTM eligibility in season_year = prev_year + 1)
CREATE TABLE IF NOT EXISTS previous_season_squads (
    id TEXT PRIMARY KEY, -- e.g. '2014-CSK-ms-dhoni' (keyed by target auction season_year!)
    auction_year INTEGER NOT NULL REFERENCES historical_seasons(season_year),
    source_season_year INTEGER NOT NULL,
    franchise_id TEXT NOT NULL REFERENCES historical_franchises(id),
    player_id TEXT NOT NULL REFERENCES historical_players(id),
    is_capped BOOLEAN NOT NULL,
    contract_salary_lakhs INTEGER NOT NULL CHECK (contract_salary_lakhs >= 0),
    salary_status TEXT NOT NULL CHECK (salary_status IN ('verified', 'reported', 'estimated')),
    data_source TEXT NOT NULL,
    UNIQUE (auction_year, franchise_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_prev_squads_lookup ON previous_season_squads(auction_year, franchise_id);

-- 6. Configurable Auction Rule Profiles
CREATE TABLE IF NOT EXISTS auction_rule_configs (
    format TEXT PRIMARY KEY CHECK (format IN ('MINI', 'MEGA')),
    effective_date TEXT NOT NULL,
    source_reference TEXT NOT NULL,
    config_json JSONB NOT NULL
);

-- 7. Private Multiplayer Rooms (ephemeral unless explicitly saved)
CREATE TABLE IF NOT EXISTS rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_code TEXT NOT NULL UNIQUE,
    season_year INTEGER NOT NULL REFERENCES historical_seasons(season_year),
    format TEXT NOT NULL CHECK (format IN ('MINI', 'MEGA')),
    bid_timer_seconds INTEGER NOT NULL CHECK (bid_timer_seconds IN (5, 10, 15)),
    rtm_timer_seconds INTEGER NOT NULL DEFAULT 18 CHECK (rtm_timer_seconds BETWEEN 10 AND 30),
    status TEXT NOT NULL CHECK (status IN ('LOBBY', 'RETENTION', 'ACTIVE', 'COMPLETED')),
    auction_phase TEXT NOT NULL CHECK (auction_phase IN ('NONE', 'BIDDING', 'RTM_ASK_ORIGINAL', 'RTM_COUNTER_BID', 'RTM_FINAL_MATCH')),
    is_paused BOOLEAN NOT NULL DEFAULT FALSE,
    is_saved BOOLEAN NOT NULL DEFAULT FALSE,
    lot_version INTEGER NOT NULL DEFAULT 1,
    current_lot_index INTEGER NOT NULL DEFAULT 0,
    current_pool_entry_id TEXT REFERENCES historical_auction_pools(id),
    current_bid_lakhs INTEGER,
    current_bidder_team_id UUID,
    rtm_eligible_team_id UUID,
    rtm_counter_bid_lakhs INTEGER,
    phase_started_at TIMESTAMPTZ,
    phase_expires_at TIMESTAMPTZ,
    remaining_ms_on_pause INTEGER,
    admin_participant_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '4 hours')
);

CREATE INDEX IF NOT EXISTS idx_rooms_code ON rooms(room_code);
CREATE INDEX IF NOT EXISTS idx_rooms_expiry ON rooms(expires_at) WHERE is_saved = FALSE;

-- 8. Room Participants (authenticated via server-issued session token hash)
CREATE TABLE IF NOT EXISTS room_participants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    session_token_hash TEXT NOT NULL UNIQUE,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    is_ready BOOLEAN NOT NULL DEFAULT FALSE,
    is_connected BOOLEAN NOT NULL DEFAULT TRUE,
    last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_participants_room ON room_participants(room_id);

-- 9. Room Teams (Franchise claims, purse state, AI config, RTM cards)
CREATE TABLE IF NOT EXISTS room_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    franchise_id TEXT NOT NULL REFERENCES historical_franchises(id),
    display_name TEXT NOT NULL,
    short_code TEXT NOT NULL,
    accent_hex TEXT NOT NULL,
    owner_participant_id UUID REFERENCES room_participants(id) ON DELETE SET NULL,
    is_ai BOOLEAN NOT NULL DEFAULT TRUE,
    ai_personality TEXT, -- e.g. 'CONSERVATIVE', 'AGGRESSIVE', 'BALANCED', 'SPECIALIST', 'OPPORTUNISTIC'
    starting_purse_lakhs INTEGER NOT NULL DEFAULT 13000,
    remaining_purse_lakhs INTEGER NOT NULL DEFAULT 13000 CHECK (remaining_purse_lakhs >= 0),
    spent_lakhs INTEGER NOT NULL DEFAULT 0 CHECK (spent_lakhs >= 0),
    squad_count INTEGER NOT NULL DEFAULT 0 CHECK (squad_count BETWEEN 0 AND 25),
    overseas_count INTEGER NOT NULL DEFAULT 0 CHECK (overseas_count BETWEEN 0 AND 8),
    rtm_cards_total INTEGER NOT NULL DEFAULT 0,
    rtm_cards_remaining INTEGER NOT NULL DEFAULT 0 CHECK (rtm_cards_remaining >= 0),
    retentions_locked BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (room_id, franchise_id),
    UNIQUE (room_id, owner_participant_id)
);

CREATE INDEX IF NOT EXISTS idx_room_teams_room ON room_teams(room_id);

-- 10. Room Player Queue & Live Lot Status
CREATE TABLE IF NOT EXISTS room_players (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    pool_entry_id TEXT NOT NULL REFERENCES historical_auction_pools(id),
    player_id TEXT NOT NULL REFERENCES historical_players(id),
    full_name TEXT NOT NULL,
    nationality TEXT NOT NULL,
    is_overseas BOOLEAN NOT NULL,
    primary_role TEXT NOT NULL,
    base_price_lakhs INTEGER NOT NULL,
    is_capped BOOLEAN NOT NULL,
    is_marquee BOOLEAN NOT NULL,
    auction_set TEXT,
    previous_franchise_id TEXT REFERENCES historical_franchises(id),
    queue_order INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'CURRENT', 'SOLD', 'UNSOLD', 'RETAINED')),
    sold_to_team_id UUID REFERENCES room_teams(id),
    sold_price_lakhs INTEGER,
    acquired_via TEXT CHECK (acquired_via IN ('AUCTION', 'RTM', 'RETENTION', 'AI_FILL')),
    UNIQUE (room_id, player_id),
    UNIQUE (room_id, queue_order)
);

CREATE INDEX IF NOT EXISTS idx_room_players_queue ON room_players(room_id, queue_order);

-- 11. Lot Skips (tracks which teams opted out of the current lot)
CREATE TABLE IF NOT EXISTS room_lot_skips (
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    lot_index INTEGER NOT NULL,
    team_id UUID NOT NULL REFERENCES room_teams(id) ON DELETE CASCADE,
    PRIMARY KEY (room_id, lot_index, team_id)
);

-- 12. Retention Selections (validated pre-auction, deducted once)
CREATE TABLE IF NOT EXISTS room_retentions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    team_id UUID NOT NULL REFERENCES room_teams(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES historical_players(id),
    is_capped BOOLEAN NOT NULL,
    retention_slot INTEGER,
    deduction_lakhs INTEGER NOT NULL CHECK (deduction_lakhs >= 0),
    salary_status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (room_id, player_id)
);

-- 13. Team Squads & Purchases (authoritative squad roster per team)
CREATE TABLE IF NOT EXISTS team_squad_players (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    team_id UUID NOT NULL REFERENCES room_teams(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES historical_players(id),
    full_name TEXT NOT NULL,
    nationality TEXT NOT NULL,
    is_overseas BOOLEAN NOT NULL,
    primary_role TEXT NOT NULL,
    is_capped BOOLEAN NOT NULL,
    price_lakhs INTEGER NOT NULL CHECK (price_lakhs >= 0),
    acquired_via TEXT NOT NULL CHECK (acquired_via IN ('RETENTION', 'AUCTION', 'RTM', 'AI_FILL')),
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (room_id, player_id)
);

CREATE INDEX IF NOT EXISTS idx_squad_players_room_team ON team_squad_players(room_id, team_id);

-- 14. Idempotency Guard for Bid / Action Requests
CREATE TABLE IF NOT EXISTS room_action_idempotency (
    room_id UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (room_id, idempotency_key)
);

-- 15. Saved Auction History (final-results archive ONLY, view-only, no bid-by-bid replay)
CREATE TABLE IF NOT EXISTS saved_auction_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_code TEXT NOT NULL,
    season_year INTEGER NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('MINI', 'MEGA')),
    saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    saved_by_name TEXT NOT NULL,
    summary_json JSONB NOT NULL, -- overall stats + participants + final squads & prices
    UNIQUE (room_code, saved_at)
);
