// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { FilterBar } from "../../src/web/filters";
import { CompareView } from "../../src/web/compare";
import { locatedOptions, MapView, type Located } from "../../src/web/map";
import { boardUrl, NamePrompt, SharePanel, VoteButtons } from "../../src/web/share";
import { BoardTable } from "../../src/web/board/BoardTable";
import type { Filter } from "../../src/core/board";
import { board, CATALOG, option } from "../helpers/fixtures";

const XSS = '<img src=x onerror="window.__pwned=1">';

async function noAxeViolations(el: Element) {
  const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
}

describe("FilterBar", () => {
  function setup(over: Partial<Parameters<typeof FilterBar>[0]> = {}) {
    const onChange = vi.fn();
    const onHide = vi.fn();
    const utils = render(<FilterBar catalog={CATALOG} filters={[]} onChange={onChange} propose={null} hideUnknown={false} onHideUnknown={onHide} {...over} />);
    return { onChange, onHide, ...utils };
  }

  it("turns a request into chips and shows unmapped phrases", async () => {
    const propose = vi.fn(async () => ({ filters: [{ id: "f1", attr: "price", op: "lt" as const, value: 200, by: "ai" as const }], unmapped: ["near the beach"] }));
    const { onChange } = setup({ propose });
    await userEvent.type(screen.getByLabelText("Filter in plain words"), "under 200 near the beach");
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    expect(propose).toHaveBeenCalledWith("under 200 near the beach");
    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ attr: "price" })]);
    expect(screen.getByText("Not applied: “near the beach”")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss: near the beach" }));
    expect(screen.queryByText(/Not applied/)).toBeNull();
  });

  it("an empty request does nothing; a failed request shows the error", async () => {
    const propose = vi.fn(async () => { throw new Error("Demo limit reached"); });
    setup({ propose });
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    expect(propose).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Filter in plain words"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    expect(screen.getByRole("alert").textContent).toBe("Demo limit reached");
  });

  it("a non-Error failure shows a generic message", async () => {
    setup({ propose: async () => { throw "x"; } });
    await userEvent.type(screen.getByLabelText("Filter in plain words"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Set filters" }));
    expect(screen.getByRole("alert").textContent).toBe("The request failed.");
  });

  it("edits, removes, adds and clears chips", async () => {
    const filters: Filter[] = [{ id: "f1", attr: "price", op: "lt", value: 200, by: "ai" }];
    const { onChange, onHide } = setup({ filters });
    await userEvent.click(screen.getByRole("button", { name: "Edit filter: Price < 200" }));
    const form = screen.getByRole("form", { name: "Filter" });
    await userEvent.clear(within(form).getByLabelText("Value"));
    await userEvent.type(within(form).getByLabelText("Value"), "150");
    await userEvent.click(within(form).getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith([{ id: "f1", attr: "price", op: "lt", value: 150, by: "user" }]);
    await userEvent.click(screen.getByRole("button", { name: "Remove filter: Price < 200" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
    const add = screen.getByRole("form", { name: "Filter" });
    await userEvent.selectOptions(within(add).getByLabelText("Attribute"), "pets");
    await userEvent.type(within(add).getByLabelText("Value"), "maybe");
    await userEvent.click(within(add).getByRole("button", { name: "Apply" }));
    expect(within(add).getByRole("alert").textContent).toBe("Enter a value for Pets allowed.");
    await userEvent.clear(within(add).getByLabelText("Value"));
    await userEvent.type(within(add).getByLabelText("Value"), "yes");
    await userEvent.click(within(add).getByRole("button", { name: "Apply" }));
    expect(onChange).toHaveBeenLastCalledWith([filters[0], expect.objectContaining({ attr: "pets", op: "eq", value: true, by: "user" })]);
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onChange).toHaveBeenLastCalledWith([]);
    await userEvent.click(screen.getByLabelText(/Hide options with unknown/));
    expect(onHide).toHaveBeenCalledWith(true);
  });

  it("between needs two numbers; Cancel closes the form; date attributes use a date input", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Add filter" }));
    const form = screen.getByRole("form", { name: "Filter" });
    await userEvent.selectOptions(within(form).getByLabelText("Condition"), "between");
    await userEvent.type(within(form).getByLabelText("Value"), "100");
    await userEvent.click(within(form).getByRole("button", { name: "Apply" }));
    expect(within(form).getByRole("alert").textContent).toContain("two numbers");
    await userEvent.selectOptions(within(form).getByLabelText("Attribute"), "available");
    expect((within(form).getByLabelText("Value") as HTMLInputElement).type).toBe("date");
    await userEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Filter" })).toBeNull();
  });

  it("editing a between chip shows both numbers; an op the type lacks falls back", async () => {
    setup({ filters: [{ id: "f", attr: "price", op: "between", value: [1, 2], by: "ai" }, { id: "g", attr: "pets", op: "lt", value: true, by: "ai" }] });
    await userEvent.click(screen.getByRole("button", { name: "Edit filter: Price between 1–2" }));
    expect((screen.getByLabelText("Value") as HTMLInputElement).value).toBe("1-2");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit filter: Pets allowed < yes" }));
    expect((screen.getByLabelText("Condition") as HTMLSelectElement).value).toBe("eq");
  });

  it("has no axe violations", async () => {
    const { container } = setup({ propose: async () => ({ filters: [], unmapped: [] }), filters: [{ id: "f", attr: "beds", op: "gte", value: 2, by: "user" }] });
    await noAxeViolations(container);
  });
});

describe("CompareView", () => {
  it("marks the best value in text and shows pros and cons", async () => {
    const cheap = option("cheap", { title: "Cheap", pros: [], cons: ["small"] });
    cheap.cells.price = { value: { t: "money", amount: 90, currency: "USD" }, by: "user" };
    const onClose = vi.fn();
    const { container } = render(<CompareView board={board({ options: [option("a"), cheap] })} ids={["a", "cheap"]} onClose={onClose} />);
    const row = screen.getByRole("rowheader", { name: /Price/ }).closest("tr")!;
    expect(within(row).getByText("Best")).toBeTruthy();
    expect(screen.getByText("quiet")).toBeTruthy();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole("button", { name: "Back to table" }));
    expect(onClose).toHaveBeenCalled();
    await noAxeViolations(container);
  });
});

describe("MapView", () => {
  const withPoint = (id: string, by: "geocoder" | "user") => {
    const o = option(id, { title: id === "x" ? XSS : `Home ${id}` });
    o.cells.address = { value: { t: "location", address: `${id} Street`, point: { lat: 38 + Math.random(), lng: -9, by } }, by: "user" };
    return o;
  };

  it("locatedOptions picks options with a point", () => {
    const l = locatedOptions([withPoint("a", "user"), option("b")], CATALOG);
    expect(l.map((x) => x.id)).toEqual(["a"]);
  });

  it("renders pins, a list alternative, safe popups, select and place", async () => {
    const located = locatedOptions([withPoint("a", "geocoder"), withPoint("x", "user")], CATALOG);
    const onSelect = vi.fn();
    const onPlace = vi.fn();
    const { container, rerender } = render(
      <MapView located={located} tileUrl="https://t.test/{z}/{x}/{y}.png" attribution="© OSM" attributionUrl="https://osm.test/copyright" selected="a" onSelect={onSelect} placing={null} onPlace={onPlace} />,
    );
    expect(container.querySelectorAll(".leaflet-marker-icon")).toHaveLength(2);
    expect(screen.getByText("a Street (approx.)")).toBeTruthy();
    expect(screen.getByText("x Street (pin placed by hand)")).toBeTruthy();
    await userEvent.click(within(container.querySelector(".map-list") as HTMLElement).getByRole("button", { name: "Home a" }));
    expect(onSelect).toHaveBeenCalledWith("a");
    expect(screen.getAllByRole("button", { name: "Home a" })).toHaveLength(2); // the pin is keyboard-reachable too
    const icons = container.querySelectorAll(".leaflet-marker-icon");
    fireEvent.click(icons[1]!);
    expect(onSelect).toHaveBeenCalledWith("x");
    // The popup holds the planted HTML as text, never as an element.
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
    const map = container.querySelector(".map")!;
    fireEvent.click(map, { clientX: 10, clientY: 10 });
    expect(onPlace).not.toHaveBeenCalled();
    rerender(<MapView located={located} tileUrl="https://t.test/{z}/{x}/{y}.png" attribution="© OSM" attributionUrl="https://osm.test/copyright" selected={null} onSelect={onSelect} placing="a" onPlace={onPlace} />);
    expect(screen.getByRole("status").textContent).toContain("Click the map");
    fireEvent.click(map, { clientX: 10, clientY: 10 });
    expect(onPlace).toHaveBeenCalledWith("a", expect.objectContaining({ by: "user" }));
  });

  // OSM tile policy: attribution text with a link to the copyright page, shown on the map.
  it("attribution links to the copyright page and stays text-only", () => {
    const { container } = render(<MapView located={[]} tileUrl="https://t.test/{z}/{x}/{y}.png" attribution={`© OSM ${XSS}`} attributionUrl="https://osm.test/copyright" selected={null} onSelect={vi.fn()} placing={null} onPlace={vi.fn()} />);
    const ctl = container.querySelector(".leaflet-control-attribution")!;
    const a = ctl.querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://osm.test/copyright");
    expect(a.textContent).toBe(`© OSM ${XSS}`);
    expect(ctl.querySelector("img")).toBeNull();
  });

  it("attribution without a safe https link is plain text", () => {
    const { container } = render(<MapView located={[]} tileUrl="https://t.test/{z}/{x}/{y}.png" attribution="© OSM" attributionUrl={"javascript:alert(1)"} selected={null} onSelect={vi.fn()} placing={null} onPlace={vi.fn()} />);
    const ctl = container.querySelector(".leaflet-control-attribution")!;
    expect(ctl.querySelector("a")).toBeNull();
    expect(ctl.textContent).toBe("© OSM");
  });

  it("says when no option has a location", () => {
    render(<MapView located={[]} tileUrl="https://t.test/{z}/{x}/{y}.png" attribution="© OSM" attributionUrl="https://osm.test/copyright" selected={null} onSelect={vi.fn()} placing={null} onPlace={vi.fn()} />);
    expect(screen.getByText(/No option has a location yet/)).toBeTruthy();
  });

  it("popup content is text-only", () => {
    const located: Located[] = [{ id: "x", title: XSS, address: XSS, point: { lat: 1, lng: 1, by: "user" } }];
    const { container } = render(<MapView located={located} tileUrl="https://t.test/{z}/{x}/{y}.png" attribution="© OSM" attributionUrl="https://osm.test/copyright" selected={null} onSelect={vi.fn()} placing={null} onPlace={vi.fn()} />);
    act(() => {
      fireEvent.click(container.querySelector(".leaflet-marker-icon")!);
    });
    const popup = container.querySelector(".leaflet-popup-content");
    if (popup) {
      expect(popup.querySelector("img")).toBeNull();
      expect(popup.textContent).toContain(XSS);
    }
    expect(container.querySelector('img[src="x"]')).toBeNull();
  });
});

describe("share and votes", () => {
  it("SharePanel shows links, copies, rotates and confirms delete", async () => {
    const onRotate = vi.fn(async () => {});
    const onDelete = vi.fn(async () => {});
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { container } = render(<SharePanel origin="https://b.test" shareToken={"s".repeat(22)} ownerToken={"o".repeat(22)} onRotate={onRotate} onDelete={onDelete} />);
    expect((screen.getByLabelText("Group link (view and vote)") as HTMLInputElement).value).toBe(`https://b.test/b#${"s".repeat(22)}`);
    await userEvent.click(screen.getAllByRole("button", { name: "Copy" })[0]!);
    expect(writeText).toHaveBeenCalledWith(`https://b.test/b#${"s".repeat(22)}`);
    expect(screen.getAllByRole("status")[0]!.textContent).toBe("Copied.");
    writeText.mockRejectedValueOnce(new Error("denied"));
    await userEvent.click(screen.getAllByRole("button", { name: "Copy" })[1]!);
    expect(screen.getAllByRole("status")[1]!.textContent).toBe("Select the link and copy it.");
    fireEvent.focus(screen.getByLabelText("Your edit link (keep it private)"));
    await userEvent.click(screen.getByRole("button", { name: "Make a new group link" }));
    expect(onRotate).toHaveBeenCalledWith("share");
    await userEvent.click(screen.getByRole("button", { name: "Make a new edit link" }));
    expect(onRotate).toHaveBeenCalledWith("owner");
    await userEvent.click(screen.getByRole("button", { name: "Delete board" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(onDelete).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Delete board" }));
    await userEvent.click(screen.getByRole("button", { name: "Yes, delete the board" }));
    expect(onDelete).toHaveBeenCalled();
    await noAxeViolations(container);
  });

  it("SharePanel without a stored group link offers to create one", () => {
    render(<SharePanel origin="o" shareToken={null} ownerToken="t" onRotate={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Create a group link" })).toBeTruthy();
    expect(boardUrl("https://x", "t")).toBe("https://x/b#t");
  });

  it("NamePrompt needs a name; VoteButtons toggle", async () => {
    const onSave = vi.fn();
    render(<NamePrompt onSave={onSave} />);
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Your name for votes"), " Ann ");
    await userEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(onSave).toHaveBeenCalledWith("Ann");
    const onVote = vi.fn();
    const { rerender } = render(<VoteButtons title="A" up={2} down={1} mine={undefined} onVote={onVote} />);
    await userEvent.click(screen.getByRole("button", { name: "Vote for A" }));
    await userEvent.click(screen.getByRole("button", { name: "Vote against A" }));
    expect(onVote.mock.calls).toEqual([[1], [-1]]);
    rerender(<VoteButtons title="A" up={2} down={1} mine={1} onVote={onVote} />);
    await userEvent.click(screen.getByRole("button", { name: "Vote for A" }));
    rerender(<VoteButtons title="A" up={2} down={1} mine={-1} onVote={onVote} />);
    await userEvent.click(screen.getByRole("button", { name: "Vote against A" }));
    expect(onVote.mock.calls.slice(2)).toEqual([[0], [0]]);
  });
});

describe("BoardTable", () => {
  function setup(over: Partial<Parameters<typeof BoardTable>[0]> = {}) {
    const h = { onToggle: vi.fn(), onVote: vi.fn(), onSetCell: vi.fn(), onRemove: vi.fn(), onPlacePin: vi.fn() };
    const checked = option("c", { title: XSS });
    checked.cells.beds = { value: null, by: "ai", check: true, span: "nine bedrooms" };
    checked.cells.address = { value: { t: "location", address: "1 Main", point: { lat: 1, lng: 1, by: "user" } }, by: "user", span: XSS };
    const utils = render(
      <BoardTable catalog={CATALOG} options={[option("a"), checked]} unknown={{ c: ["beds", "gone"] }} owner selected={["a"]} focus="a"
        votes={{ a: { up: 2, down: 0 } }} mine={{ a: 1 }} canVote {...h} {...over} />,
    );
    return { ...h, ...utils };
  }

  it("shows values, unknown marks and check flags; planted HTML stays text", () => {
    const { container } = setup();
    expect(screen.getByText(/Unknown: Bedrooms, gone/)).toBeTruthy();
    expect(screen.getByText(/not found in the text — check it/)).toBeTruthy();
    expect(screen.getAllByText(XSS).length).toBeGreaterThan(0);
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector("tr.focus")).toBeTruthy();
  });

  it("edits a cell, rejects bad input, cancels with Escape", async () => {
    const { onSetCell } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Edit Bedrooms of Home a" }));
    const input = screen.getByLabelText("New value for Bedrooms");
    await userEvent.clear(input);
    await userEvent.type(input, "many");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("alert").textContent).toBe("Not a valid number.");
    await userEvent.clear(input);
    await userEvent.type(input, "4{Enter}");
    expect(onSetCell).toHaveBeenCalledWith("a", "beds", { t: "number", n: 4 });
    await userEvent.click(screen.getByRole("button", { name: "Edit Notes of Home a" }));
    await userEvent.type(screen.getByLabelText("New value for Notes"), "{Escape}");
    expect(screen.queryByLabelText("New value for Notes")).toBeNull();
  });

  it("select, vote, remove and place pin", async () => {
    const h = setup();
    await userEvent.click(screen.getByLabelText("Select Home a"));
    expect(h.onToggle).toHaveBeenCalledWith("a");
    await userEvent.click(screen.getByRole("button", { name: "Vote for Home a" }));
    expect(h.onVote).toHaveBeenCalledWith("a", 0);
    await userEvent.click(screen.getByRole("button", { name: "Remove Home a" }));
    expect(h.onRemove).toHaveBeenCalledWith("a");
    await userEvent.click(screen.getAllByRole("button", { name: "Place pin" })[0]!);
    expect(h.onPlacePin).toHaveBeenCalledWith("a");
  });

  it("a viewer without a name sees counts only; no location column means no pin button", async () => {
    const { container } = setup({ owner: false, canVote: false, catalog: CATALOG.filter((a) => a.type !== "location"), unknown: {} });
    expect(screen.queryByRole("button", { name: /Vote for/ })).toBeNull();
    expect(screen.getAllByText(/▲ \d ▼ \d/).length).toBe(2);
    expect(screen.queryByRole("button", { name: "Place pin" })).toBeNull();
    await noAxeViolations(container);
  });

  it("an owner on a board without a location column gets no pin button", () => {
    setup({ catalog: CATALOG.filter((a) => a.type !== "location") });
    expect(screen.queryByRole("button", { name: "Place pin" })).toBeNull();
  });
});
