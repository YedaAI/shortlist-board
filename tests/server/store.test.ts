import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BoardStore, cleanName, poolExecutor, postgresExecutor, StoreError, STORE_LIMITS, type PoolLike } from "../../src/server/store";
import { DAY_MS } from "../../src/core/state";
import { board, option } from "../helpers/fixtures";
import { testDb } from "../helpers/db";

let db: Awaited<ReturnType<typeof testDb>>;
let store: BoardStore;
const T0 = Date.UTC(2026, 10, 20, 12);
const VOTER = "v".repeat(22);

beforeAll(async () => {
  db = await testDb();
});
beforeEach(async () => {
  await db.reset();
  store = new BoardStore(db);
});

describe("create / authorize / load", () => {
  it("returns two tokens, keeps only hashes, and loads by either", async () => {
    const { id, ownerToken, shareToken } = await store.create(board(), T0);
    expect(ownerToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const [row] = await db.query<{ owner_token_hash: Uint8Array }>("select owner_token_hash from boards");
    expect(Buffer.from(row!.owner_token_hash).toString()).not.toContain(ownerToken);
    expect(await store.authorize(ownerToken, T0)).toEqual({ boardId: id, role: "owner" });
    expect(await store.authorize(shareToken, T0)).toEqual({ boardId: id, role: "viewer" });
    expect(await store.authorize("x".repeat(22), T0)).toBeNull();
    const { board: b, votes, mine } = await store.load(id);
    expect(b.options.map((o) => o.id)).toEqual(["a", "b", "c"]);
    expect(b.version).toBe(1);
    expect(b.expiresAt).toBe(new Date(T0 + 30 * DAY_MS).toISOString());
    expect(votes).toEqual({});
    expect(mine).toEqual({});
  });

  it("rejects an invalid board and a board over 512 KB", async () => {
    await expect(store.create({ title: 5 }, T0)).rejects.toMatchObject({ code: "invalid" });
    const catalog = Array.from({ length: 12 }, (_, k) => ({ key: `l${k}`, label: "L", type: "list" as const }));
    const cells = Object.fromEntries(catalog.map((a) => [a.key, { value: { t: "list" as const, items: Array(10).fill("i".repeat(80)) }, by: "user" as const, span: "s".repeat(400) }]));
    const options = Array.from({ length: 30 }, (_, i) => option(`o${i}`, { cells, sourceText: "x".repeat(4000) }));
    expect(JSON.stringify(options).length).toBeGreaterThan(STORE_LIMITS.boardBytes);
    await expect(store.create({ title: "t", catalog, options, filters: [] }, T0)).rejects.toMatchObject({ code: "too_large" });
  });

  it("verifies AI spans on save (L3)", async () => {
    const o = option("a");
    o.cells.beds = { value: { t: "number", n: 7 }, by: "ai", span: "2 bedrooms" };
    const { id } = await store.create(board({ options: [o] }), T0);
    expect((await store.load(id)).board.options[0]!.cells.beds).toEqual({ value: null, by: "ai", check: true });
  });

  it("refuses new boards when the demo is full (M5)", async () => {
    await db.query("insert into settings (key, value) values ('x', 'y')");
    const many = STORE_LIMITS.maxBoards;
    await db.pg.exec(
      `insert into boards (id, owner_token_hash, share_token_hash, title, catalog, filters, created_at, last_owner_edit_at, expires_at)
       select gen_random_uuid(), decode(md5(g::text), 'hex'), decode(md5('s' || g::text), 'hex'), 't', '[]', '[]', now(), now(), now() + interval '1 day'
       from generate_series(1, ${many}) g`,
    );
    await expect(store.create(board(), T0)).rejects.toMatchObject({ code: "full" });
  });

  it("load of a missing board throws not_found", async () => {
    await expect(store.load("00000000-0000-0000-0000-000000000000")).rejects.toBeInstanceOf(StoreError);
  });

  it("records daily stats, counting a board once when it reaches 3 options", async () => {
    const small = await store.create(board({ options: [option("a")] }), T0);
    await store.create(board(), T0);
    await store.applyEdits(small.id, 1, [{ kind: "add_options", options: [option("b"), option("c")] }], T0);
    await store.applyEdits(small.id, 2, [{ kind: "rename", title: "again" }], T0);
    expect(await store.stats()).toEqual([{ day: "2026-11-20", boardsCreated: 2, boardsGe3: 2 }]);
  });
});

describe("edits", () => {
  it("applies edits, bumps the version and resets the clock (T9)", async () => {
    const { id } = await store.create(board(), T0);
    const later = T0 + 5 * DAY_MS;
    const v = await store.applyEdits(id, 1, [{ kind: "remove_option", option: "b" }, { kind: "rename", title: "New" }], later);
    expect(v).toBe(2);
    const b = (await store.load(id)).board;
    expect(b.title).toBe("New");
    expect(b.options.map((o) => o.id)).toEqual(["a", "c"]);
    expect(b.expiresAt).toBe(new Date(later + 30 * DAY_MS).toISOString());
    expect(b.lastEditedAt).toBe(new Date(later).toISOString());
  });

  it("a stale version is a conflict; a bad edit is invalid; a missing board is not_found", async () => {
    const { id } = await store.create(board(), T0);
    await expect(store.applyEdits(id, 7, [{ kind: "rename", title: "x" }], T0)).rejects.toMatchObject({ code: "conflict" });
    await expect(store.applyEdits(id, 1, [{ kind: "remove_option", option: "zz" }], T0)).rejects.toMatchObject({ code: "invalid" });
    await expect(store.applyEdits("00000000-0000-0000-0000-000000000000", 1, [{ kind: "rename", title: "x" }], T0)).rejects.toMatchObject({ code: "not_found" });
  });

  it("a removed option takes its votes with it", async () => {
    const { id } = await store.create(board(), T0);
    await store.vote(id, "b", VOTER, "Ann", 1, T0);
    await store.applyEdits(id, 1, [{ kind: "remove_option", option: "b" }], T0);
    expect((await db.query("select * from votes")).length).toBe(0);
  });
});

describe("votes", () => {
  it("upserts one vote per voter and option; 0 removes it; tallies and mine", async () => {
    const { id } = await store.create(board(), T0);
    await store.vote(id, "a", VOTER, "Ann", 1, T0);
    await store.vote(id, "a", VOTER, "Ann", -1, T0);
    await store.vote(id, "a", "w".repeat(22), "Bo", -1, T0);
    await store.vote(id, "b", VOTER, "Ann", 1, T0);
    await store.vote(id, "b", VOTER, "Ann", 0, T0);
    const l = await store.load(id, VOTER);
    expect(l.votes).toEqual({ a: { up: 0, down: 2 } });
    expect(l.mine).toEqual({ a: -1 });
  });

  it("a vote cannot touch an option of another board (M1 IDOR)", async () => {
    const one = await store.create(board(), T0);
    const two = await store.create(board({ options: [option("x")] }), T0);
    await expect(store.vote(one.id, "x", VOTER, "Ann", 1, T0)).rejects.toMatchObject({ code: "not_found" });
    await expect(store.vote(two.id, "a", VOTER, "Ann", 1, T0)).rejects.toMatchObject({ code: "not_found" });
    await expect(store.vote("00000000-0000-0000-0000-000000000000", "a", VOTER, "Ann", 1, T0)).rejects.toMatchObject({ code: "not_found" });
  });

  it("needs a display name after cleaning, and strips bidi and control characters (L4)", async () => {
    const { id } = await store.create(board(), T0);
    await expect(store.vote(id, "a", VOTER, "‮\u0007", 1, T0)).rejects.toMatchObject({ code: "invalid" });
    expect(cleanName(" A‮nn\u0000 ")).toBe("Ann");
  });

  it("T10: a vote moves expiry to now + 30d; T11: never past the last owner edit + 90d (M8)", async () => {
    const { id } = await store.create(board(), T0);
    const t1 = T0 + 20 * DAY_MS;
    await store.vote(id, "a", VOTER, "Ann", 1, t1);
    expect((await store.load(id)).board.expiresAt).toBe(new Date(t1 + 30 * DAY_MS).toISOString());
    const t2 = T0 + 75 * DAY_MS;
    await store.vote(id, "a", VOTER, "Ann", 1, t2);
    expect((await store.load(id)).board.expiresAt).toBe(new Date(T0 + 90 * DAY_MS).toISOString());
  });
});

describe("retention, rotation, delete", () => {
  it("T15: an expired board is deleted on read and gives null", async () => {
    const { id, ownerToken } = await store.create(board(), T0);
    await store.vote(id, "a", VOTER, "Ann", 1, T0);
    expect(await store.authorize(ownerToken, T0 + 31 * DAY_MS)).toBeNull();
    expect((await db.query("select * from boards")).length).toBe(0);
    expect((await db.query("select * from options")).length).toBe(0);
    expect((await db.query("select * from votes")).length).toBe(0);
  });

  it("T16: purge deletes only expired boards and old rate windows", async () => {
    await store.create(board(), T0);
    const keep = await store.create(board(), T0 + 20 * DAY_MS);
    await db.query("insert into rate_window values ('k', $1::timestamptz, 1)", [new Date(T0).toISOString()]);
    expect(await store.purgeExpired(T0 + 31 * DAY_MS)).toBe(1);
    expect((await db.query<{ id: string }>("select id from boards")).map((r) => r.id)).toEqual([keep.id]);
    expect((await db.query("select * from rate_window")).length).toBe(0);
  });

  it("T12/T13: rotation kills the old link", async () => {
    const { id, ownerToken, shareToken } = await store.create(board(), T0);
    const share2 = await store.rotate(id, "share");
    expect(await store.authorize(shareToken, T0)).toBeNull();
    expect(await store.authorize(share2, T0)).toEqual({ boardId: id, role: "viewer" });
    const owner2 = await store.rotate(id, "owner");
    expect(await store.authorize(ownerToken, T0)).toBeNull();
    expect((await store.authorize(owner2, T0))!.role).toBe("owner");
  });

  it("T18: delete cascades", async () => {
    const { id } = await store.create(board(), T0);
    await store.delete(id);
    expect((await db.query("select * from options")).length).toBe(0);
  });

  it("optionSource reads one option's text, scoped to the board", async () => {
    const { id } = await store.create(board(), T0);
    expect(await store.optionSource(id, "a")).toContain("Home a");
    expect(await store.optionSource(id, "zz")).toBeNull();
  });
});

describe("poolExecutor", () => {
  function fakePool(fail = false) {
    const log: string[] = [];
    const client = {
      async query(sql: string) {
        log.push(sql);
        if (fail && sql === "boom") throw new Error("boom");
        return { rows: [{ sql }] };
      },
      release: () => log.push("release"),
    };
    const pool: PoolLike = { query: async (sql) => ({ rows: [{ sql }] }), connect: async () => client };
    return { pool, log };
  }

  it("runs a transaction on one client and commits; nested transactions join it", async () => {
    const { pool, log } = fakePool();
    const exec = poolExecutor(pool);
    expect(await exec.query("select 1")).toEqual([{ sql: "select 1" }]);
    await exec.transaction(async (q) => {
      await q.query("a");
      await q.transaction(async (q2) => q2.query("b"));
    });
    expect(log).toEqual(["BEGIN", "a", "b", "COMMIT", "release"]);
  });

  it("rolls back on a throw", async () => {
    const { pool, log } = fakePool(true);
    await expect(poolExecutor(pool).transaction((q) => q.query("boom"))).rejects.toThrow("boom");
    expect(log).toEqual(["BEGIN", "boom", "ROLLBACK", "release"]);
  });

  it("postgresExecutor builds a lazy pool (no connection on create)", () => {
    expect(postgresExecutor("postgres://u:p@localhost:5432/db").query).toBeTypeOf("function");
    expect(postgresExecutor("postgres://u:p@db.example.com/db").transaction).toBeTypeOf("function");
  });
});
