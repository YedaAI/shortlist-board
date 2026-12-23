// BoardStore: boards, options and votes over a SqlExecutor. Every write is scoped by
// the board id that authorize() returned (M1). Retention follows the board-lifecycle
// state model: an owner edit sets expiry to now + 30 days; a vote does too, but never
// past the last owner edit + 90 days (M8); an expired board is deleted on read (T15).
import { randomUUID } from "node:crypto";
import { applyEdit, EditError, validateBoard, type Board, type BoardContent, type Edit, type Option } from "../../core/board/index.js";
import { verifyCells } from "../../core/ai/index.js";
import { boardTransition, expiryAfter, DAY_MS, RETENTION_DAYS } from "../../core/state/index.js";
import { hashToken, mintToken, type Access } from "../access/index.js";
import { log } from "../log/index.js";
import type { SqlExecutor } from "./sql.js";

export const STORE_LIMITS = { boardBytes: 512_000, maxBoards: 5_000 } as const;
/** Days a rate-limit window row (keyed by a daily HMAC of the client IP) is kept. */
export const RATE_KEEP_DAYS = 2;

export class StoreError extends Error {
  constructor(public readonly code: "invalid" | "conflict" | "not_found" | "too_large" | "full", message: string = code) {
    super(message);
    this.name = "StoreError";
  }
}

export interface Tally {
  up: number;
  down: number;
}
export interface LoadedBoard {
  board: Board;
  votes: Record<string, Tally>;
  mine: Record<string, 1 | -1>;
}

const iso = (t: number) => new Date(t).toISOString();
const ms = (d: unknown) => new Date(d as string).getTime();
const dayOf = (t: number) => iso(t).slice(0, 10);

/** L4: voter names lose bidi and control characters. */
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001F\u007F‎‏‪-‮⁦-⁩]/g, "").trim().slice(0, 40);
}

interface BoardRow {
  id: string;
  title: string;
  catalog: unknown;
  filters: unknown;
  version: number;
  last_owner_edit_at: unknown;
  expires_at: unknown;
  counted_ge3: boolean;
}
interface OptionRow {
  id: string;
  title: string;
  cells: unknown;
  pros: unknown;
  cons: unknown;
  source_text: string;
}

export class BoardStore {
  constructor(private readonly db: SqlExecutor) {}

  /** Validate, verify AI spans (L3), insert. Returns the two tokens once; only hashes are kept. */
  async create(input: unknown, now: number): Promise<{ id: string; ownerToken: string; shareToken: string }> {
    const content = this.check(input);
    const id = randomUUID();
    const ownerToken = mintToken();
    const shareToken = mintToken();
    await this.db.transaction(async (q) => {
      const [{ n }] = (await q.query<{ n: number }>("select count(*)::int as n from boards")) as [{ n: number }];
      if (n >= STORE_LIMITS.maxBoards) throw new StoreError("full", "the demo is full; try again later");
      await q.query(
        `insert into boards (id, owner_token_hash, share_token_hash, title, catalog, filters, bytes, counted_ge3, created_at, last_owner_edit_at, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $9::timestamptz, $10::timestamptz)`,
        [id, hashToken(ownerToken), hashToken(shareToken), content.title, JSON.stringify(content.catalog), JSON.stringify(content.filters),
          this.bytes(content), content.options.length >= 3, iso(now), iso(now + RETENTION_DAYS * DAY_MS)],
      );
      await this.writeOptions(q, id, [], content.options, now);
      await q.query(
        `insert into board_stats (day, boards_created, boards_ge3) values ($1::date, 1, $2)
         on conflict (day) do update set boards_created = board_stats.boards_created + 1, boards_ge3 = board_stats.boards_ge3 + $2`,
        [dayOf(now), content.options.length >= 3 ? 1 : 0],
      );
    });
    return { id, ownerToken, shareToken };
  }

  /** Token → access. An expired board is deleted here and gives null (T15, M8). */
  async authorize(token: string, now: number): Promise<Access | null> {
    const h = hashToken(token);
    const rows = await this.db.query<{ id: string; owner: boolean; expires_at: unknown }>(
      "select id, owner_token_hash = $1 as owner, expires_at from boards where owner_token_hash = $1 or share_token_hash = $1",
      [h],
    );
    const r = rows[0];
    if (!r) return null;
    if (ms(r.expires_at) <= now) {
      const step = boardTransition("expired", "REQUEST_RECEIVED", {});
      await this.db.query("delete from boards where id = $1", [r.id]);
      log("board_expired_on_read", { row: step.row });
      return null;
    }
    return { boardId: r.id, role: r.owner ? "owner" : "viewer" };
  }

  async load(boardId: string, voterId?: string): Promise<LoadedBoard> {
    const [b] = await this.db.query<BoardRow>("select * from boards where id = $1", [boardId]);
    if (!b) throw new StoreError("not_found");
    const opts = await this.db.query<OptionRow>("select * from options where board_id = $1 order by position", [boardId]);
    const tallies = await this.db.query<{ option_id: string; up: number; down: number }>(
      `select option_id, count(*) filter (where value = 1)::int as up, count(*) filter (where value = -1)::int as down
       from votes where board_id = $1 group by option_id`,
      [boardId],
    );
    const mine: Record<string, 1 | -1> = {};
    if (voterId) {
      for (const v of await this.db.query<{ option_id: string; value: number }>(
        "select option_id, value from votes where board_id = $1 and voter_hash = $2",
        [boardId, hashToken(voterId)],
      )) mine[v.option_id] = v.value as 1 | -1;
    }
    return {
      board: {
        id: b.id,
        title: b.title,
        catalog: b.catalog as Board["catalog"],
        filters: b.filters as Board["filters"],
        options: opts.map((o) => ({
          id: o.id, title: o.title, cells: o.cells as Option["cells"], pros: o.pros as string[], cons: o.cons as string[], sourceText: o.source_text,
        })),
        version: b.version,
        lastEditedAt: iso(ms(b.last_owner_edit_at)),
        expiresAt: iso(ms(b.expires_at)),
      },
      votes: Object.fromEntries(tallies.map((t) => [t.option_id, { up: t.up, down: t.down }])),
      mine,
    };
  }

  /** Apply edits at a known version (409 on a stale one). An owner edit resets the clock (T9). */
  async applyEdits(boardId: string, version: number, edits: Edit[], now: number): Promise<number> {
    return this.db.transaction(async (q) => {
      const [lock] = await q.query<{ counted_ge3: boolean }>("select counted_ge3 from boards where id = $1 for update", [boardId]);
      if (!lock) throw new StoreError("not_found");
      const { board } = await new BoardStore(q).load(boardId);
      if (board.version !== version) throw new StoreError("conflict", "the board changed; reload it");
      let content: BoardContent = { title: board.title, catalog: board.catalog, options: board.options, filters: board.filters };
      try {
        for (const e of edits) content = applyEdit(content, e);
      } catch (e) {
        throw new StoreError("invalid", (e as EditError).message);
      }
      content = this.check(content);
      const step = boardTransition("ready", "OWNER_EDIT", {});
      const expires = expiryAfter(step.actions[0]!, now, now);
      const ge3 = content.options.length >= 3;
      await q.query(
        `update boards set title = $2, catalog = $3, filters = $4, version = version + 1, bytes = $5,
           last_owner_edit_at = $6::timestamptz, expires_at = $7::timestamptz, counted_ge3 = counted_ge3 or $8
         where id = $1 and version = $9`,
        [boardId, content.title, JSON.stringify(content.catalog), JSON.stringify(content.filters), this.bytes(content), iso(now), iso(expires), ge3, version],
      );
      if (ge3 && !lock.counted_ge3) {
        await q.query(
          `insert into board_stats (day, boards_ge3) values ($1::date, 1)
           on conflict (day) do update set boards_ge3 = board_stats.boards_ge3 + 1`,
          [dayOf(now)],
        );
      }
      await this.writeOptions(q, boardId, board.options, content.options, now);
      return version + 1;
    });
  }

  /** Upsert one vote (value 0 removes it). Moves the clock by T10/T11. */
  async vote(boardId: string, optionId: string, voterId: string, name: string, value: 1 | -1 | 0, now: number): Promise<void> {
    const display = cleanName(name);
    if (display === "") throw new StoreError("invalid", "a display name is required");
    await this.db.transaction(async (q) => {
      const [b] = await q.query<{ last_owner_edit_at: unknown }>("select last_owner_edit_at from boards where id = $1 for update", [boardId]);
      if (!b) throw new StoreError("not_found");
      const [o] = await q.query("select 1 from options where board_id = $1 and id = $2", [boardId, optionId]);
      if (!o) throw new StoreError("not_found", "no such option on this board");
      if (value === 0) {
        await q.query("delete from votes where board_id = $1 and option_id = $2 and voter_hash = $3", [boardId, optionId, hashToken(voterId)]);
      } else {
        await q.query(
          `insert into votes (board_id, option_id, voter_hash, display_name, value, at) values ($1, $2, $3, $4, $5, $6::timestamptz)
           on conflict (board_id, option_id, voter_hash) do update set display_name = $4, value = $5, at = $6::timestamptz`,
          [boardId, optionId, hashToken(voterId), display, value, iso(now)],
        );
      }
      const last = ms(b.last_owner_edit_at);
      const step = boardTransition("ready", "VOTE_CAST", { now, lastOwnerEdit: last });
      await q.query("update boards set expires_at = $2::timestamptz where id = $1", [boardId, iso(expiryAfter(step.actions[0]!, now, last))]);
    });
  }

  /** T12/T13: a new token replaces the old hash, so old links stop working. */
  async rotate(boardId: string, which: "share" | "owner"): Promise<string> {
    const token = mintToken();
    const col = which === "share" ? "share_token_hash" : "owner_token_hash";
    await this.db.query(`update boards set ${col} = $2 where id = $1`, [boardId, hashToken(token)]);
    return token;
  }

  /** T17–T20: options and votes go by cascade. */
  async delete(boardId: string): Promise<void> {
    await this.db.query("delete from boards where id = $1", [boardId]);
  }

  /** T16 plus housekeeping: expired boards, old rate windows. */
  async purgeExpired(now: number): Promise<number> {
    const gone = await this.db.query("delete from boards where expires_at <= $1::timestamptz returning id", [iso(now)]);
    await this.db.query("delete from rate_window where window_start < $1::timestamptz", [iso(now - RATE_KEEP_DAYS * DAY_MS)]);
    return gone.length;
  }

  async optionSource(boardId: string, optionId: string): Promise<string | null> {
    const [r] = await this.db.query<{ source_text: string }>("select source_text from options where board_id = $1 and id = $2", [boardId, optionId]);
    return r ? r.source_text : null;
  }

  async stats(): Promise<{ day: string; boardsCreated: number; boardsGe3: number }[]> {
    const rows = await this.db.query<{ day: unknown; boards_created: number; boards_ge3: number }>("select * from board_stats order by day");
    return rows.map((r) => ({ day: iso(ms(r.day)).slice(0, 10), boardsCreated: r.boards_created, boardsGe3: r.boards_ge3 }));
  }

  private check(input: unknown): BoardContent {
    const v = validateBoard(input);
    if (!v.ok) throw new StoreError("invalid", v.errors.slice(0, 5).join("; "));
    const content = { ...v.board, options: v.board.options.map((o) => verifyCells(v.board.catalog, o)) };
    if (this.bytes(content) > STORE_LIMITS.boardBytes) throw new StoreError("too_large", "the board is over 512 KB");
    return content;
  }

  private bytes(c: BoardContent): number {
    return JSON.stringify(c).length;
  }

  private async writeOptions(q: SqlExecutor, boardId: string, before: Option[], after: Option[], now: number): Promise<void> {
    const keep = new Set(after.map((o) => o.id));
    for (const o of before) if (!keep.has(o.id)) await q.query("delete from options where board_id = $1 and id = $2", [boardId, o.id]);
    for (const [i, o] of after.entries()) {
      await q.query(
        `insert into options (board_id, id, position, title, cells, pros, cons, source_text, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)
         on conflict (board_id, id) do update set position = $3, title = $4, cells = $5, pros = $6, cons = $7, source_text = $8, updated_at = $9::timestamptz`,
        [boardId, o.id, i, o.title, JSON.stringify(o.cells), JSON.stringify(o.pros), JSON.stringify(o.cons), o.sourceText, iso(now)],
      );
    }
  }
}
