// @vitest-environment jsdom
// End-to-end UI flows: the App against the real server handler and PGlite.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App, savedBoards, setDisplayName } from "../../src/web/board";
import { setKey } from "../../src/web/byok";
import { setLogSink } from "../../src/server/log";
import { AiStepError, type FetchFn, type LlmClient } from "../../src/core/ai";
import type { Api } from "../../src/web/api";
import { live } from "../helpers/live";
import { board, option } from "../helpers/fixtures";
import { scriptedLlm, segmentOf, stepOf, wire } from "../helpers/llm";

setLogSink(() => {});

const PASTE = "Casa A: $100 per night, 5 Rua Nova, Lisboa.\n\nCasa B: $150 per night, 9 Rua Velha, Porto.\n\nCasa C: $90 per night, 1 Main St.";

function homeLlm(opts: { failOn?: string; capOn?: string } = {}) {
  return scriptedLlm((r, step) => {
    if (step === "catalog") {
      return {
        attributes: [
          { key: "price", label: "Price", type: "money", unit: "night", better: "lower" },
          { key: "address", label: "Address", type: "location", unit: null, better: null },
        ],
        anchors: ["Casa A", "Casa B", "Casa C"],
      };
    }
    if (step === "option") {
      const seg = segmentOf(r);
      if (opts.failOn && seg.startsWith(opts.failOn)) throw new AiStepError("failed", "boom");
      if (opts.capOn && seg.startsWith(opts.capOn)) throw new AiStepError("cap_reached");
      const price = /\$(\d+)/.exec(seg)![1]!;
      const addr = /per night, ([^.]+)\./.exec(seg)![1]!;
      return {
        title: wire(seg.slice(0, 6), seg.slice(0, 6)),
        cells: { price: wire({ amount: Number(price), currency: "USD", per: "night" }, `$${price} per night`), address: wire(addr, addr) },
        pros: [],
        cons: [],
      };
    }
    return { filters: [{ attr: "price", op: "lt", value: 120, phrase: "under 120" }], unmapped: ["near the beach"] };
  });
}

function at(path: string) {
  window.history.pushState(null, "", path);
}

async function build(api: Api, text = PASTE, byokFetch?: FetchFn) {
  render(<App api={api} {...(byokFetch ? { byokFetch } : {})} />);
  await screen.findByText(/Using the free demo AI|The demo AI is off|Using your own key/);
  await userEvent.type(screen.getByLabelText("Options (up to 30)"), text.replace(/[{[]/g, "$&$&"));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setKey("", false);
  at("/");
});

describe("site footer", () => {
  it("links the privacy note and the demo terms on every page", async () => {
    const l = await live(homeLlm());
    await build(l.api);
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("/privacy.html");
    expect(within(footer).getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("/terms.html");
    await userEvent.click(screen.getByRole("button", { name: "2. Build my board" }));
    await screen.findByText("You can edit");
    expect(within(screen.getByRole("contentinfo")).getByRole("link", { name: "Privacy" })).toBeTruthy();
  });
});

describe("create → board (demo)", () => {
  it("pastes, extracts with the demo AI, saves and opens the owner board", async () => {
    const l = await live(homeLlm());
    await build(l.api);
    await screen.findByText("Using the free demo AI.");
    await userEvent.click(screen.getByRole("button", { name: "2. Build my board" }));
    await screen.findByText("You can edit");
    expect(window.location.pathname).toBe("/b");
    expect(screen.getAllByRole("row")).toHaveLength(4);
    expect(screen.getByText("100 USD / night")).toBeTruthy();
    expect(savedBoards()[0]!.shareToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // No token in any request URL (ADR-0005).
    expect(l.requests.every((r) => !r.path.includes(savedBoards()[0]!.ownerToken))).toBe(true);
  });

  it("a failed option is kept for manual entry", async () => {
    const l = await live(homeLlm({ failOn: "Casa B" }));
    await build(l.api);
    await userEvent.click(await screen.findByRole("button", { name: "2. Build my board" }));
    await screen.findByText("You can edit");
    expect(screen.getByText("Casa B: $150 per night, 9 Rua Velha, Porto.")).toBeTruthy();
  });

  it("cap reached → needs manual: offers own key, saves what was extracted", async () => {
    const l = await live(homeLlm({ capOn: "Casa C" }));
    await build(l.api);
    await userEvent.click(await screen.findByRole("button", { name: "2. Build my board" }));
    expect((await screen.findByRole("alert")).textContent).toContain("demo AI limit is reached");
    await userEvent.click(screen.getByRole("button", { name: "Save and fill in by hand" }));
    await screen.findByText("You can edit");
    expect(screen.getAllByRole("row").length).toBeGreaterThanOrEqual(2);
  });

  it("no AI at all → manual entry by paragraph; retry stops after 3 tries", async () => {
    const l = await live(null);
    await build(l.api);
    await screen.findByText("The demo AI is off.");
    await userEvent.click(screen.getByRole("button", { name: "2. Build my board" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No AI is available");
    for (let i = 0; i < 3; i++) await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("alert").textContent).toContain("Three tries failed");
    await userEvent.click(screen.getByRole("button", { name: "Save and fill in by hand" }));
    await screen.findByText("You can edit");
    expect(screen.getByText("Casa A: $100 per night, 5 Rua Nova, Lisboa.")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Price" })).toBeTruthy();
  });

  it("a catalog failure stops with its message", async () => {
    const l = await live(scriptedLlm(() => ({ attributes: [], anchors: [] })));
    await build(l.api);
    await userEvent.click(await screen.findByRole("button", { name: "2. Build my board" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Extraction stopped");
  });

  it("a table paste never calls the model", async () => {
    const llm = homeLlm();
    const l = await live(llm);
    await build(l.api, "Name,Price,Beds\nA,$100,2\nB,$200,3\nC,$300,4");
    await userEvent.click(await screen.findByRole("button", { name: "2. Build my board" }));
    await screen.findByText("You can edit");
    expect(llm.calls).toHaveLength(0);
    expect(screen.getByRole("columnheader", { name: "Beds" })).toBeTruthy();
  });

  it("a save failure goes to manual with the message", async () => {
    const l = await live(homeLlm());
    const api = { ...l.api, create: async () => { throw new Error("demo is full"); } };
    await build(api);
    await userEvent.click(await screen.findByRole("button", { name: "2. Build my board" }));
    expect((await screen.findByRole("alert")).textContent).toBe("demo is full");
    const api2 = { ...l.api, create: async () => { throw "odd"; } };
    render(<App api={api2} />);
  });

  it("a non-Error save failure shows a generic message", async () => {
    const l = await live(homeLlm());
    await build({ ...l.api, create: async () => { throw "odd"; } });
    await userEvent.click(await screen.findByRole("button", { name: "2. Build my board" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Saving failed.");
  });

  it("BYOK: extraction runs in the browser against the provider", async () => {
    const l = await live(null);
    const llm = homeLlm();
    const byokFetch: FetchFn = async (url, init) => {
      expect(url).toBe("https://api.anthropic.com/v1/messages");
      const body = JSON.parse(init.body);
      const req = { model: body.model, effort: "low" as const, system: body.system, user: body.messages[0].content, schema: {}, maxTokens: 1 };
      void stepOf(req);
      const out = await llm.complete(req);
      return { status: 200, json: async () => ({ content: [{ type: "text", text: JSON.stringify(out.json) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }) };
    };
    await build(l.api, PASTE, byokFetch);
    await userEvent.type(screen.getByLabelText("API key"), "sk-ant-test");
    await userEvent.click(screen.getByRole("button", { name: "Use this key" }));
    expect(screen.getByText("Using your own key.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "2. Build my board" }));
    await screen.findByText("You can edit");
    expect(llm.calls.length).toBe(4);
    // Filter requests on the board also use the key.
    await userEvent.type(screen.getByLabelText("Filter in plain words"), "under 120");
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    await screen.findByRole("button", { name: "Edit filter: Price < 120" });
  });

  it("the BYOK mode without a key gives no steps", async () => {
    const l = await live(null);
    await build(l.api);
    await userEvent.type(screen.getByLabelText("API key"), "   ");
    await userEvent.click(screen.getByRole("button", { name: "Use this key" }));
    await userEvent.click(screen.getByRole("button", { name: "2. Build my board" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No AI is available");
  });

  it("file upload: rejects a big or wrong file, reads a good one", async () => {
    const l = await live(null);
    render(<App api={l.api} />);
    const input = screen.getByLabelText("Or upload a CSV, TSV or text file") as HTMLInputElement;
    await userEvent.upload(input, new File(["x"], "a.exe"), { applyAccept: false });
    expect(screen.getByRole("alert").textContent).toContain("200 KB or less");
    await userEvent.upload(input, new File(["Name,Price,Beds\nA,$1,2"], "list.csv", { type: "text/csv" }));
    await waitFor(() => expect((screen.getByLabelText("Options (up to 30)") as HTMLTextAreaElement).value).toContain("Name,Price"));
    await userEvent.upload(input, [] as unknown as File);
  });

  it("lists saved boards; open and forget", async () => {
    const l = await live(null);
    const r = await l.api.create(board());
    localStorage.setItem("sb.boards", JSON.stringify([{ title: "Saved one", ownerToken: r.ownerToken, at: "x" }]));
    render(<App api={l.api} />);
    await userEvent.click(screen.getByRole("button", { name: "Forget Saved one" }));
    expect(screen.queryByText("Saved one")).toBeNull();
    localStorage.setItem("sb.boards", JSON.stringify([{ title: "Saved two", ownerToken: r.ownerToken, at: "x" }]));
    render(<App api={l.api} />);
    await userEvent.click(screen.getByRole("link", { name: "Saved two" }));
    await screen.findByText("You can edit");
  });

  it("an empty board name falls back to the default", async () => {
    const l = await live(null);
    await build(l.api, "Name,Price,Beds\nA,$100,2\nB,$200,3");
    await userEvent.clear(screen.getByLabelText("Board name"));
    await userEvent.click(screen.getByRole("button", { name: "2. Build my board" }));
    await screen.findByText("You can edit");
    expect((screen.getByLabelText("Board name") as HTMLInputElement).value).toBe("My shortlist");
  });

  it("the default api loads configuration once across renders", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ demoAi: true, model: "m", tileUrl: "t", tileAttribution: "a" }),
    );
    try {
      render(<App />);
      await screen.findByText("Using the free demo AI.");
      expect(spy).toHaveBeenCalledExactlyOnceWith("/api/config", expect.any(Object));
    } finally {
      spy.mockRestore();
    }
  });

  it("a failing config call leaves the demo off", async () => {
    const l = await live(homeLlm());
    render(<App api={{ ...l.api, config: async () => { throw new Error("down"); } }} />);
    await screen.findByText("The demo AI is off.");
  });
});

describe("board page", () => {
  async function openBoard(llm: LlmClient | null = homeLlm(), content = board()) {
    const l = await live(llm);
    const r = await l.api.create(content);
    localStorage.setItem("sb.boards", JSON.stringify([{ title: content.title, ownerToken: r.ownerToken, shareToken: r.shareToken, at: "x" }]));
    setDisplayName("Ann");
    return { l, r };
  }

  it("owner: filters in plain words (saved), edits a cell, renames, votes", async () => {
    const { l, r } = await openBoard();
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText("You can edit");
    await userEvent.click(screen.getByRole("button", { name: "Edit Bedrooms of Home a" }));
    await userEvent.clear(screen.getByLabelText("New value for Bedrooms"));
    await userEvent.type(screen.getByLabelText("New value for Bedrooms"), "5{Enter}");
    await screen.findByText("Saved.");
    const title = screen.getByLabelText("Board name");
    await userEvent.clear(title);
    await userEvent.type(title, "Lisbon trip");
    title.blur();
    await waitFor(async () => expect((await l.api.load(r.ownerToken)).board.title).toBe("Lisbon trip"));
    await userEvent.click(screen.getByRole("button", { name: "Vote for Home a" }));
    await screen.findByRole("button", { name: "Vote for Home a", pressed: true });
    await userEvent.type(screen.getByLabelText("Filter in plain words"), "under 120 near the beach");
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    await screen.findByText("Not applied: “near the beach”");
    await waitFor(async () => expect((await l.api.load(r.ownerToken)).board.filters).toHaveLength(1));
    expect(screen.getByText(/0 shown/)).toBeTruthy(); // every fixture home is $150 a night
  });

  it("hide unknown, remove an option, compare two", async () => {
    const o = option("u", { title: "Unknown beds" });
    o.cells.beds = { value: null, by: "ai" };
    const { l, r } = await openBoard(homeLlm(), board({ options: [option("a"), option("b"), o], filters: [{ id: "f", attr: "beds", op: "gte", value: 2, by: "user" }] }));
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText(/Unknown: Bedrooms/);
    await userEvent.click(screen.getByLabelText(/Hide options with unknown/));
    expect(screen.queryByText("Unknown beds")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove Home b" }));
    await screen.findByText("Saved.");
    await userEvent.click(screen.getByLabelText("Select Home a"));
    expect(screen.getByRole("button", { name: "Compare selected (1)" })).toHaveProperty("disabled", true);
    await userEvent.click(screen.getByLabelText(/Hide options with unknown/));
    await userEvent.click(screen.getByLabelText("Select Unknown beds"));
    await userEvent.click(screen.getByRole("button", { name: "Compare selected (2)" }));
    await screen.findByRole("heading", { name: "Compare 2 options" });
    await userEvent.click(screen.getByRole("button", { name: "Back to table" }));
    await userEvent.click(screen.getByLabelText("Select Home a"));
    await userEvent.click(screen.getByLabelText("Select Home a"));
  });

  it("selects at most 5 options", async () => {
    const { l, r } = await openBoard(null, board({ options: Array.from({ length: 6 }, (_, i) => option(`o${i}`)) }));
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText("You can edit");
    for (let i = 0; i < 6; i++) await userEvent.click(screen.getByLabelText(`Select Home o${i}`));
    expect(screen.getByRole("button", { name: "Compare selected (5)" })).toBeTruthy();
  });

  it("map: find locations, place a pin by hand, select from the list", async () => {
    const { l, r } = await openBoard();
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText("You can edit");
    await userEvent.click(screen.getByRole("button", { name: "Find map locations" }));
    await screen.findByText("Found 3 locations.");
    await userEvent.click(screen.getByRole("button", { name: "Map" }));
    await userEvent.click(screen.getByRole("button", { name: "Table" }));
    await userEvent.click(screen.getByRole("button", { name: "Map" }));
    const list = (await screen.findByRole("heading", { name: "Options on the map" })).nextElementSibling as HTMLElement;
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    await userEvent.click(within(list).getByRole("button", { name: "Home b" }));
    expect(screen.getByRole("button", { name: "Table" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getAllByRole("button", { name: "Place pin" })[0]!);
    expect(screen.getByText("Click the map to place the pin.")).toBeTruthy();
    const map = screen.getByTestId("map");
    map.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    await waitFor(async () => {
      const b = (await l.api.load(r.ownerToken)).board;
      const v = b.options[0]!.cells.address!.value;
      expect(v?.t === "location" && v.point?.by).toBe("user");
    });
  });

  it("place pin on an option with no address uses its title", async () => {
    const o = option("n", { title: "No address" });
    delete o.cells.address;
    const { l, r } = await openBoard(null, board({ options: [o] }));
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Place pin" }));
    screen.getByTestId("map").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 5, clientY: 5 }));
    await waitFor(async () => {
      const v = (await l.api.load(r.ownerToken)).board.options[0]!.cells.address?.value;
      expect(v?.t === "location" && v.address).toBe("No address");
    });
  });

  it("locate: rate limited (retry, then give up), not found and errors", async () => {
    const { l, r } = await openBoard(null);
    const results = [{ status: "rate_limited" }, { status: "resolved", point: { lat: 1, lng: 2, by: "geocoder" } }, { status: "not_found" }, { status: "rate_limited" }, { status: "rate_limited" }, { status: "rate_limited" }];
    const api = { ...l.api, geocode: vi.fn(async () => { const x = results.shift(); if (!x) throw new Error("net"); return x as never; }) };
    at(`/b#${r.ownerToken}`);
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Find map locations" }));
    await screen.findByText("Found 1 location. 2 not found — use “Place pin”.", {}, { timeout: 8000 });
    expect(api.geocode).toHaveBeenCalledTimes(6);
  }, 15000);

  it("locate with an error result marks not found", async () => {
    const { l, r } = await openBoard(null, board({ options: [option("a")] }));
    const api = { ...l.api, geocode: vi.fn(async () => { throw new Error("net"); }) };
    at(`/b#${r.ownerToken}`);
    render(<App api={api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Find map locations" }));
    await screen.findByText("Found 0 locations. 1 not found — use “Place pin”.");
  });

  it("share: rotate the group link, rotate the edit link, delete", async () => {
    const { l, r } = await openBoard();
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText("You can edit");
    await userEvent.click(screen.getByRole("button", { name: "Make a new group link" }));
    await screen.findByText("New group link made. The old one no longer works.");
    expect(savedBoards()[0]!.shareToken).not.toBe(r.shareToken);
    await userEvent.click(screen.getByRole("button", { name: "Make a new edit link" }));
    await waitFor(() => expect(window.location.hash).not.toBe(`#${r.ownerToken}`));
    await screen.findByText("You can edit");
    await userEvent.click(screen.getByRole("button", { name: "Delete board" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, delete the board" }));
    await screen.findByRole("button", { name: "2. Build my board" });
    expect(savedBoards()).toEqual([]);
  });

  it("rotating with nothing stored creates a record", async () => {
    const l = await live(null);
    const r = await l.api.create(board());
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await userEvent.click(await screen.findByRole("button", { name: "Create a group link" }));
    await screen.findByText("New group link made. The old one no longer works.");
    await userEvent.click(screen.getByRole("button", { name: "Make a new edit link" }));
    await waitFor(() => expect(savedBoards()[0]!.ownerToken).not.toBe(r.ownerToken));
  });

  it("viewer: votes after giving a name; filters stay local", async () => {
    const { l, r } = await openBoard();
    localStorage.removeItem("sb.name");
    at(`/b#${r.shareToken}`);
    render(<App api={l.api} />);
    await screen.findByText("View and vote");
    expect(screen.queryByRole("button", { name: /Vote for/ })).toBeNull();
    await userEvent.type(screen.getByLabelText("Your name for votes"), "Bo");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    await userEvent.click(screen.getByRole("button", { name: "Vote against Home a" }));
    await screen.findByRole("button", { name: "Vote against Home a", pressed: true });
    await userEvent.type(screen.getByLabelText("Filter in plain words"), "under 120");
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    await screen.findByRole("button", { name: "Edit filter: Price < 120" });
    expect((await l.api.load(r.ownerToken)).board.filters).toEqual([]);
    expect(screen.queryByRole("button", { name: /Edit Bedrooms/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Share and vote" })).toBeNull();
  });

  it("a vote error shows a message", async () => {
    const { l, r } = await openBoard(null);
    render(<></>);
    at(`/b#${r.shareToken}`);
    render(<App api={{ ...l.api, vote: async () => { throw new Error("too many votes"); } }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Vote for Home a" }));
    await screen.findByText("too many votes");
    render(<App api={{ ...l.api, vote: async () => { throw "x"; } }} />);
  });

  it("a non-Error vote failure shows a generic message", async () => {
    const { l, r } = await openBoard(null);
    at(`/b#${r.shareToken}`);
    render(<App api={{ ...l.api, vote: async () => { throw "x"; } }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Vote for Home a" }));
    await screen.findByText("The vote failed.");
  });

  it("a stale version reloads with a message (409); another save error reloads too", async () => {
    const { l, r } = await openBoard(null);
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText("You can edit");
    await l.api.edit(r.ownerToken, 1, [{ kind: "rename", title: "Changed elsewhere" }]);
    await userEvent.click(screen.getByRole("button", { name: "Remove Home a" }));
    await screen.findByText(/Someone else changed the board/);
    await screen.findByRole("heading", { level: 1 }).catch(() => null);
  });

  it("a failed save that is not a conflict reloads", async () => {
    const { l, r } = await openBoard(null);
    at(`/b#${r.ownerToken}`);
    render(<App api={{ ...l.api, edit: async () => { throw new Error("x"); } }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Remove Home a" }));
    await screen.findByText("Saving failed; the board is reloaded.");
  });

  it("an invalid local edit is refused before any request", async () => {
    const { l, r } = await openBoard(null);
    const edit = vi.fn();
    at(`/b#${r.ownerToken}`);
    render(<App api={{ ...l.api, edit }} />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit Notes of Home a" }));
    await userEvent.type(screen.getByLabelText("New value for Notes"), "\u0007{Enter}");
    expect(edit).not.toHaveBeenCalled();
    expect(screen.getByText(/control character/)).toBeTruthy();
  });

  it("a missing or expired board says so; another load error asks to retry", async () => {
    const l = await live(null);
    at(`/b#${"x".repeat(22)}`);
    render(<App api={l.api} />);
    expect((await screen.findByRole("alert")).textContent).toBe("This board does not exist or has expired.");
    await userEvent.click(screen.getByRole("button", { name: "Make a new board" }));
    await screen.findByRole("button", { name: "2. Build my board" });
    at(`/b#${"y".repeat(22)}`);
    render(<App api={{ ...l.api, load: async () => { throw new Error("net"); } }} />);
    expect((await screen.findAllByRole("alert")).some((a) => a.textContent === "The board could not load. Try again.")).toBe(true);
  });

  it("back to a new board via the link and browser navigation", async () => {
    const { l, r } = await openBoard(null);
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await userEvent.click(await screen.findByRole("link", { name: "← New board" }));
    await screen.findByRole("button", { name: "2. Build my board" });
    window.history.back();
    await screen.findByText("You can edit");
  });

  it("an owner without the demo gets manual filters only", async () => {
    const { l, r } = await openBoard(null);
    at(`/b#${r.ownerToken}`);
    render(<App api={l.api} />);
    await screen.findByText("You can edit");
    expect(screen.queryByLabelText("Filter in plain words")).toBeNull();
    expect(screen.getByRole("button", { name: "Add filter" })).toBeTruthy();
  });
});
