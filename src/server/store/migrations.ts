// Schema (ARCHITECTURE.md Data model, with the security amendments): composite FK
// from votes to options (M1), a retention clock with a 90-day ceiling (M8), a
// spend ledger by bucket (M6), and a settings row for the kill switch (L6).
import type { SqlExecutor } from "./sql.js";

export const MIGRATIONS: string[] = [
  `create table if not exists boards (
     id uuid primary key,
     owner_token_hash bytea unique not null,
     share_token_hash bytea unique not null,
     title text not null check (length(title) <= 120),
     catalog jsonb not null,
     filters jsonb not null,
     version int not null default 1,
     bytes int not null default 0,
     counted_ge3 boolean not null default false,
     created_at timestamptz not null,
     last_owner_edit_at timestamptz not null,
     expires_at timestamptz not null)`,
  `create table if not exists options (
     board_id uuid not null references boards(id) on delete cascade,
     id text not null,
     position smallint not null,
     title text not null,
     cells jsonb not null,
     pros jsonb not null,
     cons jsonb not null,
     source_text text not null check (length(source_text) <= 4000),
     updated_at timestamptz not null,
     primary key (board_id, id))`,
  `create table if not exists votes (
     board_id uuid not null,
     option_id text not null,
     voter_hash bytea not null,
     display_name text not null check (length(display_name) between 1 and 40),
     value smallint not null check (value in (-1, 1)),
     at timestamptz not null,
     primary key (board_id, option_id, voter_hash),
     foreign key (board_id, option_id) references options(board_id, id) on delete cascade)`,
  `create table if not exists spend_bucket (
     bucket text primary key,
     cap_usd float8 not null,
     reserved_usd float8 not null default 0,
     spent_usd float8 not null default 0)`,
  `create table if not exists spend_call (
     id uuid primary key,
     buckets text[] not null,
     kind text not null,
     model text not null,
     reserved_usd float8 not null,
     actual_usd float8,
     input_tokens int,
     output_tokens int,
     status text not null,
     at timestamptz not null)`,
  `create table if not exists rate_window (
     key text not null,
     window_start timestamptz not null,
     count int not null,
     primary key (key, window_start))`,
  `create table if not exists geocode_gate (id smallint primary key check (id = 1), next_slot timestamptz not null)`,
  `create table if not exists board_stats (day date primary key, boards_created int not null default 0, boards_ge3 int not null default 0)`,
  `create table if not exists settings (key text primary key, value text not null)`,
];

export async function migrate(db: SqlExecutor): Promise<void> {
  for (const m of MIGRATIONS) await db.query(m);
}
