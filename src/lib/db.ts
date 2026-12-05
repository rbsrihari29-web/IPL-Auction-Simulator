import { PGlite } from '@electric-sql/pglite';
import { Pool, type PoolClient } from 'pg';
import fs from 'node:fs';
import path from 'node:path';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

interface GlobalDbState {
  pgPool?: Pool;
  pglite?: PGlite;
  initPromise?: Promise<void>;
  pgliteMutex: Promise<void>;
}

const globalForDb = globalThis as unknown as { __iplAuctionDb?: GlobalDbState };

function getGlobalState(): GlobalDbState {
  if (!globalForDb.__iplAuctionDb) {
    globalForDb.__iplAuctionDb = {
      pgliteMutex: Promise.resolve(),
    };
  }
  return globalForDb.__iplAuctionDb;
}

function getDatabaseUrl(): string | null {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.SUPABASE_DB_URL,
    process.env.POSTGRES_URL_NON_POOLING,
  ];
  for (const candidate of candidates) {
    const raw = candidate?.trim();
    if (!raw) continue;
    const unquoted = raw.replace(/^["'](.*)["']$/, '$1').trim();
    if (unquoted.length > 0) return unquoted;
  }
  return null;
}

function isRemotePostgres(): boolean {
  return getDatabaseUrl() !== null;
}

async function getPglite(): Promise<PGlite> {
  const state = getGlobalState();
  if (!state.pglite) {
    if (process.env.NODE_ENV === 'test' || process.env.PGLITE_MEMORY === '1') {
      state.pglite = new PGlite('memory://');
    } else if (process.env.VERCEL === '1') {
      const envLabel = process.env.VERCEL_ENV || 'production';
      throw new Error(
        `DATABASE_URL is not configured in Vercel Environment Variables (env: ${envLabel}). Add DATABASE_URL (or connect Supabase in Vercel Integrations for POSTGRES_URL) under Project Settings -> Environment Variables, then click Redeploy.`
      );
    } else {
      const dataDir = path.resolve(process.cwd(), '.data', 'pglite');
      fs.mkdirSync(dataDir, { recursive: true });
      state.pglite = new PGlite(dataDir);
    }
    await state.pglite.waitReady;
  }
  return state.pglite;
}

function prepareConnectionConfig(rawUrl: string): {
  connectionString: string;
  useSsl: boolean;
} {
  let connectionString = rawUrl;
  let useSsl =
    rawUrl.includes('supabase') ||
    rawUrl.includes('sslmode=require') ||
    rawUrl.includes('sslmode=verify') ||
    process.env.NODE_ENV === 'production';

  try {
    const parsed = new URL(rawUrl);
    const isLocalHost =
      parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (!isLocalHost) {
      useSsl = true;
    } else if (parsed.searchParams.get('sslmode') === 'disable') {
      useSsl = false;
    }
    // Strip sslmode/ssl* query params so pg-connection-string does not override ssl.rejectUnauthorized = false
    parsed.searchParams.delete('sslmode');
    parsed.searchParams.delete('sslcert');
    parsed.searchParams.delete('sslkey');
    parsed.searchParams.delete('sslrootcert');
    connectionString = parsed.toString();
  } catch {
    connectionString = rawUrl
      .replace(/([?&])(sslmode|sslcert|sslkey|sslrootcert)=[^&]*&?/gi, '$1')
      .replace(/[?&]$/, '');
  }

  return { connectionString, useSsl };
}

function getPool(): Pool {
  const state = getGlobalState();
  if (!state.pgPool) {
    const dbUrl = getDatabaseUrl();
    if (!dbUrl) {
      throw new Error('DATABASE_URL is not configured.');
    }
    const { connectionString, useSsl } = prepareConnectionConfig(dbUrl);
    state.pgPool = new Pool({
      connectionString,
      max: process.env.VERCEL === '1' ? 5 : 15,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    });
  }
  return state.pgPool;
}

async function ensureSchemaInitialized(): Promise<void> {
  const state = getGlobalState();
  if (!state.initPromise) {
    state.initPromise = (async () => {
      const schemaPath = path.resolve(process.cwd(), 'supabase', 'migrations', '0001_schema.sql');
      const schemaSql = fs.readFileSync(schemaPath, 'utf-8');
      if (isRemotePostgres()) {
        // On Supabase/remote Postgres, migrations can be pre-applied, or idempotent IF NOT EXISTS checks ensure tables exist.
        const pool = getPool();
        await pool.query(schemaSql);
        await pool.query('ALTER TABLE room_players ADD COLUMN IF NOT EXISTS auction_set TEXT');
      } else {
        const db = await getPglite();
        await db.exec(schemaSql);
        await db.exec('ALTER TABLE room_players ADD COLUMN IF NOT EXISTS auction_set TEXT');
      }
    })().catch((err) => {
      state.initPromise = undefined;
      throw err;
    });
  }
  return state.initPromise;
}

/**
 * Reset in-memory test database (used exclusively in automated test suites).
 */
export async function resetTestDatabase(): Promise<void> {
  const state = getGlobalState();
  if (state.pglite) {
    await state.pglite.close();
    state.pglite = undefined;
  }
  state.initPromise = undefined;
  state.pgliteMutex = Promise.resolve();
}

export async function dbQuery<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  await ensureSchemaInitialized();
  if (isRemotePostgres()) {
    const res = await getPool().query(sql, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }
  const db = await getPglite();
  const res = await db.query<T>(sql, params);
  return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
}

/**
 * Execute a unit of work inside an atomic PostgreSQL transaction.
 * For local PGlite (single-connection WASM), serializes transactions via a mutex
 * to mirror PostgreSQL row-lock serialization cleanly under concurrent requests.
 */
export async function runInTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  await ensureSchemaInitialized();

  if (isRemotePostgres()) {
    const client: PoolClient = await getPool().connect();
    try {
      await client.query('BEGIN');
      const wrapped: DbClient = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await client.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(wrapped);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const state = getGlobalState();
  let releaseMutex!: () => void;
  const prevMutex = state.pgliteMutex;
  state.pgliteMutex = new Promise<void>((resolve) => {
    releaseMutex = resolve;
  });

  await prevMutex;
  const db = await getPglite();
  try {
    await db.exec('BEGIN');
    const wrapped: DbClient = {
      async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
        const res = await db.query<R>(sql, params);
        return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
      },
    };
    const result = await fn(wrapped);
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    releaseMutex();
  }
}
