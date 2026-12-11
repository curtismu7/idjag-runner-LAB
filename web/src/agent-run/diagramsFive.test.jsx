// Criterion 26 (final UI standard, 2026-12-06): Topology draws the run live on an ELK layout that never moves a box mid-run, every fit in
// Topology and Flow is at most 1:1, and Flow stops refitting once the visitor zooms or pans. React Flow and ELK are wrapped so the test can
// see the props, the fits and when the layout lands.
import fs from "node:fs";
import path from "node:path";
import { useRef } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rf = vi.hoisted(() => ({ fit: [], last: null, viewport: { x: 0, y: 0, zoom: 1 } }));
vi.mock("@xyflow/react", async (load) => {
  const actual = await load();
  return {
    ...actual,
    useReactFlow: () => ({ ...actual.useReactFlow(), fitView: (opts) => { rf.fit.push(opts); return Promise.resolve(true); }, getViewport: () => rf.viewport, setViewport: (viewport) => { rf.viewport = viewport; return Promise.resolve(true); } }),
    ReactFlow: (props) => { rf.last = props; return <actual.ReactFlow {...props} />; },
  };
});
const elk = vi.hoisted(() => ({ pending: [], calls: 0, fail: false }));
vi.mock("elkjs/lib/elk.bundled.js", () => ({
  default: class {
    layout(graph) {
      elk.calls += 1;
      if (elk.fail) return Promise.reject(new Error("elk failed"));
      return new Promise((resolve) => { elk.pending.push(() => resolve({ children: graph.children.map((c, i) => ({ id: c.id, x: 1000 + i * 300, y: 700 })) })); });
    }
  },
}));
const anim = vi.hoisted(() => ({ last: null }));
vi.mock("../diagram-kit/animation/ArrowAnimation.jsx", async (load) => {
  const actual = await load();
  return { ...actual, default: (props) => { anim.last = props; return <actual.default {...props} />; } };
});
import { fireEvent, screen } from "@testing-library/react";
import TopologyView, { clearLayoutCache, compactConsoleLayout, compactSuppliedGraph, fitConsoleRoutes, routeArrows, routeViewport } from "./TopologyView";
import FlowView, { useContainerFit } from "./FlowView";

const H = (n, from, to, extra = {}) => ({ n, from, to, title: `Step ${n}`, kind: "call", verdict: "ok", mock: true, ...extra });
const run = [H(1, "agent", "gateway"), H(2, "gateway", "authorize", { verdict: "held" }), H(3, "gateway", "mcp", { verdict: "deny" }), H(4, "gateway", "agent")];
let phoneViewport = false;
const motion = (reduce) => vi.stubGlobal("matchMedia", (q) => ({ matches: phoneViewport && /max-width:\s*(600|900)px/.test(q) || Boolean(reduce) && /reduce/.test(q), media: q, addEventListener() {}, removeEventListener() {} }));
const flush = async () => { await act(async () => { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }); };
const landElk = async () => { await flush(); const go = elk.pending.splice(0); go.forEach((f) => f()); await flush(); await act(async () => { await new Promise((r) => setTimeout(r, 40)); }); };
const pos = () => Object.fromEntries(rf.last.nodes.map((n) => [n.id, n.position]));
const PHONE_CAPTIONS = { bff: "Confidential client", agent: "AI agent", mcp: "Runs the tool" };
const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth") || { configurable: true, get: () => 0 };
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight") || { configurable: true, get: () => 0 };
const elkPlaced = () => Object.values(pos()).every((p) => p.x >= 1000);

beforeEach(() => { clearLayoutCache(); rf.fit.length = 0; rf.last = null; rf.viewport = { x: 0, y: 0, zoom: 1 }; elk.pending.length = 0; elk.calls = 0; elk.fail = false; phoneViewport = false; motion(false); });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
  Object.defineProperty(HTMLElement.prototype, "clientHeight", clientHeight);
});

it("the permitted phone reflow's fallback keeps every actor contained with at least 10px effective names", async () => {
  const positions = compactConsoleLayout(["browser", "idp", "bff", "agent", "mcp", "gateway", "authorize"], true, true, false, 320);
  const boxes = Object.entries(positions).map(([id, p]) => ({ id, x: p.x, y: p.y, width: 100, height: 51 }));
  const geometry = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  const root = {
    clientWidth: 320, clientHeight: 200,
    getBoundingClientRect: () => geometry(0, 0, 320, 200),
    querySelectorAll(selector) {
      if (selector === ".react-flow__node, .dk-label") return boxes.map((box) => ({
        matches: (candidate) => candidate === ".react-flow__node",
        getBoundingClientRect: () => geometry(box.x, box.y, box.width, box.height),
      }));
      if (selector === ".react-flow__edge-path") return [];
      if (selector === ".react-flow__node .tp-node__name") return [{}];
      return [];
    },
    parentElement: { querySelectorAll: () => [] },
    closest: () => null,
    dataset: {},
  };
  const flow = { getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport: vi.fn().mockResolvedValue(true) };
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element && !element.nodeType ? { fontSize: "13px" } : computedStyle(element));
  try {
    const fitted = await compactSuppliedGraph(flow, root, { shrink: true, acceptShrink: true });
    expect(fitted).toBe(true);
    const { x, y, zoom } = flow.setViewport.mock.calls.at(-1)[0];
    expect(zoom, JSON.stringify(flow.setViewport.mock.calls)).toBeGreaterThanOrEqual(10 / 13);
    for (const box of boxes) {
      expect(x + box.x * zoom).toBeGreaterThanOrEqual(0);
      expect(x + (box.x + box.width) * zoom).toBeLessThanOrEqual(320);
      expect(y + box.y * zoom).toBeGreaterThanOrEqual(0);
      expect(y + (box.y + box.height) * zoom).toBeLessThanOrEqual(200);
    }
  } finally { vi.restoreAllMocks(); }
});

it("an initial supplied-phone fit never succeeds with a painted route clipped", async () => {
  const nodes = [{ x: 0, y: 0, width: 100, height: 50 }, { x: 0, y: 90, width: 100, height: 50 }];
  const geometry = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  const root = {
    clientWidth: 320, clientHeight: 200, dataset: {},
    getBoundingClientRect: () => geometry(0, 0, 320, 200),
    querySelectorAll(selector) {
      if (selector === ".react-flow__node, .dk-label") return nodes.map((box) => ({ matches: () => true, getBoundingClientRect: () => geometry(box.x, box.y, box.width, box.height) }));
      if (selector === ".react-flow__edge-path") return [{ getBBox: () => geometry(0, 20, 300, 240) }];
      if (selector === ".react-flow__node .tp-node__name") return [{}];
      return [];
    },
    parentElement: { querySelectorAll: () => [] }, closest: () => null,
  };
  const flow = { getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport: vi.fn().mockResolvedValue(true) };
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element && !element.nodeType ? { fontSize: "13px" } : computedStyle(element));
  const complete = await compactSuppliedGraph(flow, root, { shrink: false, acceptShrink: false });
  expect(complete).toBe(false);
  expect(root.dataset.fit).not.toBe("true");
  // The request to reflow may expose an unsuccessful viewport while React commits;
  // it must not claim that the actors alone constitute a successful fit.
  const last = flow.setViewport.mock.calls.at(-1)?.[0];
  if (last) expect(last.y + 260 * last.zoom).toBeGreaterThan(200);
});

it("a supplied-graph straight route retains its zero-area SVG geometry", async () => {
  const nodes = [{ x: 0, y: 50, width: 100, height: 50 }, { x: 0, y: 140, width: 100, height: 50 }];
  const geometry = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  const route = geometry(0, 120, 500, 0);
  const fixture = (width) => ({
    clientWidth: width, clientHeight: 200, dataset: {},
    getBoundingClientRect: () => geometry(0, 0, width, 200),
    querySelectorAll(selector) {
      if (selector === ".react-flow__node, .dk-label") return nodes.map((box) => ({ matches: () => true, getBoundingClientRect: () => geometry(box.x, box.y, box.width, box.height) }));
      if (selector === ".react-flow__edge-path") return [{ getBBox: () => route }];
      if (selector === ".react-flow__node .tp-node__name") return [{}, {}];
      return [];
    },
    parentElement: { querySelectorAll: () => [] }, closest: () => null,
  });
  const flow = { getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport: vi.fn().mockResolvedValue(true) };
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element && !element.nodeType ? { fontSize: "13px" } : computedStyle(element));
  // The compass reserves 56px. At the permitted 0.85 scale this straight route
  // needs 481px. Dropping its zero-height box would instead fit only actors.
  const fitted = fixture(481);
  expect(await compactSuppliedGraph(flow, fitted, { shrink: false, acceptShrink: false })).toBe(true);
  const viewport = flow.setViewport.mock.calls.at(-1)[0];
  expect(viewport.zoom).toBe(0.85);
  expect(viewport.x + (route.x + route.width) * viewport.zoom).toBeLessThanOrEqual(481.01);
  // The actor-only fallback also fits this wider panel. The narrow case below
  // isolates the defect: without the route it clips the route's painted end.
  // At 400px the route cannot fit at the 0.85 floor. It must remain visible
  // rather than certifying an actor-only viewport that clips its painted end.
  const narrow = fixture(400);
  expect(await compactSuppliedGraph(flow, narrow, { shrink: true, acceptShrink: false })).toBe(false);
  expect(narrow.dataset.fit).not.toBe("true");
  const provisional = flow.setViewport.mock.calls.at(-1)[0];
  expect(provisional.x + (route.x + route.width) * provisional.zoom).toBeLessThanOrEqual(400.01);
});

it("a completed zero-area adjacent path does not strand the generic Console fit", async () => {
  const root = document.createElement("div");
  Object.defineProperties(root, { clientWidth: { value: 320 }, clientHeight: { value: 200 } });
  root.innerHTML = '<svg><path class="react-flow__edge-path" /></svg><div class="react-flow__node"></div><div class="dk-label"></div>';
  document.body.append(root);
  const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, x: left, y: top, width, height });
  // An adjacent straight edge can be a point. Ordinary actor fitting misses its
  // remote route endpoint; the completed path's geometry must still participate.
  root.querySelector("path").getBBox = vi.fn().mockReturnValue({ x: 400, y: 80, width: 0, height: 0 });
  root.querySelector(".react-flow__node").getBoundingClientRect = () => box(0, 80, 100, 50);
  root.querySelector(".dk-label").getBoundingClientRect = () => box(100, 80, 10, 16);
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element?.classList?.contains("tp-node__name") || element && !element.nodeType ? { fontSize: "13px" } : computedStyle(element));
  const flow = { getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport: vi.fn().mockResolvedValue(true) };
  try {
    const initial = routeViewport(flow, root, [], { minZoom: 10 / 13, acceptShrink: true, padding: 0 }).viewport;
    const clipped = [...root.querySelectorAll(".react-flow__node, .dk-label")].map((node) => node.getBoundingClientRect()).concat([{ left: 400, right: 400, top: 80, bottom: 80 }]).some((bounds) => {
      return initial.y + bounds.bottom * initial.zoom > 200.01 || initial.x + bounds.right * initial.zoom > 320.01;
    });
    expect(clipped, JSON.stringify({ initial })).toBe(true);
    const complete = await fitConsoleRoutes(flow, root, { expectedPaths: 1, minZoom: 10 / 13, acceptShrink: true, padding: 0 });
    expect(complete).toBe(true);
    expect(flow.setViewport).toHaveBeenCalledTimes(1);
    const { x, y, zoom } = flow.setViewport.mock.calls[0][0];
    expect(zoom).toBeLessThan(initial.zoom);
    expect(zoom).toBeGreaterThanOrEqual(10 / 13);
    for (const bounds of [...root.querySelectorAll(".react-flow__node, .dk-label")].map((node) => node.getBoundingClientRect()).concat([{ left: 400, right: 400, top: 80, bottom: 80 }])) {
      expect(x + bounds.left * zoom).toBeGreaterThanOrEqual(-0.01);
      expect(x + bounds.right * zoom).toBeLessThanOrEqual(320.01);
      expect(y + bounds.top * zoom).toBeGreaterThanOrEqual(-0.01);
      expect(y + bounds.bottom * zoom).toBeLessThanOrEqual(200.01);
    }
  } finally {
    root.remove();
    vi.restoreAllMocks();
  }
});

it("the permitted supplied-phone shrink honors the actor font floor, not the old five-percent padding", async () => {
  const geometry = (x, y, width, height) => ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height });
  // Complete seven-actor graph at the 10px floor; the overlay prevents a readable placement.
  const nodes = [{ x: 0, y: 0, width: 100, height: 50 }, { x: 0, y: 66, width: 100, height: 50 }, { x: 0, y: 132, width: 100, height: 51.5 }];
  const routes = [{ x: 0, y: -4, width: 300, height: 187.5 }, { x: 0, y: 60, width: 100, height: 44 }];
  const root = {
    clientWidth: 320, clientHeight: 200,
    getBoundingClientRect: () => geometry(0, 0, 320, 200),
    querySelectorAll(selector) {
      if (selector === ".react-flow__node, .dk-label") return nodes.map((box) => ({ matches: () => true, getBoundingClientRect: () => geometry(box.x, box.y, box.width, box.height) }));
      if (selector === ".react-flow__edge-path") return routes.map((box) => ({ getBBox: () => box }));
      if (selector === ".react-flow__node .tp-node__name") return [{}];
      return [];
    },
    parentElement: { querySelectorAll: () => [{ getBoundingClientRect: () => geometry(0, 0, 320, 200) }] },
    closest: () => null,
    dataset: {},
  };
  const flow = { getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport: vi.fn().mockResolvedValue(true) };
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element && !element.nodeType ? { fontSize: "13px" } : computedStyle(element));
  try {
    const complete = await compactSuppliedGraph(flow, root, { shrink: true, acceptShrink: true });
    expect(complete).toBe(true);
    const { x, y, zoom } = flow.setViewport.mock.calls.at(-1)[0];
    expect(zoom).toBeGreaterThanOrEqual(10 / 13);
    for (const box of [...nodes, ...routes]) {
      expect(x + box.x * zoom).toBeGreaterThanOrEqual(-1);
      expect(x + (box.x + box.width) * zoom).toBeLessThanOrEqual(321);
      expect(y + box.y * zoom).toBeGreaterThanOrEqual(-1);
      expect(y + (box.y + box.height) * zoom).toBeLessThanOrEqual(201);
    }
  } finally { vi.restoreAllMocks(); }
});

it("the generic Console phone fallback contains every actor and route without shrinking names below 10px", () => {
  const positions = compactConsoleLayout(["browser", "idp", "bff", "gateway", "authorize", "mcp", "agent"], true, true, false, 320);
  const tallIds = new Set(["idp", "bff", "gateway", "authorize"]);
  const boxes = Object.entries(positions).map(([id, p]) => ({ x: p.x, y: p.y, width: 100, height: tallIds.has(id) ? 66 : 49.5, actor: true }));
  // One floating-point acceptance tolerance below the 10px floor used to count as success.
  const routes = [{ x: 0, y: 0, width: 300, height: 200 / (10 / 13 - 0.000005) }];
  const root = {
    clientWidth: 320, clientHeight: 200,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    closest: () => null,
    querySelectorAll(selector) {
      if (selector === ".react-flow__node .tp-node__name") return [{}];
      return boxes.map((box) => ({ getBoundingClientRect: () => ({ left: box.x, top: box.y, width: box.width, height: box.height }) }));
    },
  };
  const flow = { getViewport: () => ({ x: 0, y: 0, zoom: 1 }) };
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => element && !element.nodeType ? { fontSize: "13px" } : computedStyle(element));
  try {
    const { viewport, fits } = routeViewport(flow, root, routes, {
      minZoom: 10 / 13,
      acceptShrink: true,
    });
    expect(fits, 'an unfittable graph must request reflow, not certify sub-10px names').toBe(false);
    expect(viewport.zoom).toBeGreaterThanOrEqual(10 / 13);
    for (const box of boxes) {
      expect(viewport.x + box.x * viewport.zoom).toBeGreaterThanOrEqual(-1);
      expect(viewport.x + (box.x + box.width) * viewport.zoom).toBeLessThanOrEqual(321);
      expect(viewport.y + box.y * viewport.zoom).toBeGreaterThanOrEqual(-1);
      expect(viewport.y + (box.y + box.height) * viewport.zoom).toBeLessThanOrEqual(201);
    }
  } finally { vi.restoreAllMocks(); }
});

describe("Topology", () => {
  it("loads ELK lazily: no static import in TopologyView or EvidenceColumn", () => {
    const src = (f) => fs.readFileSync(path.join(process.cwd(), "src", "agent-run", f), "utf8");
    expect(src("TopologyView.jsx")).not.toMatch(/^import[^\n]*elkjs/m);
    expect(src("TopologyView.jsx")).toMatch(/import\("elkjs\/lib\/elk\.bundled\.js"\)/);
    expect(src("EvidenceColumn.jsx")).not.toMatch(/elkjs/);
  });

  it("applies the ELK layout when it lands before the first hop is drawn", async () => {
    render(<TopologyView hops={run} shown={[]} selected={null} onSelect={() => {}} runKey="a" />);
    expect(elkPlaced()).toBe(false);
    await landElk();
    expect(elkPlaced()).toBe(true);
    expect(rf.fit.length).toBeGreaterThan(0);
    rf.fit.forEach((opts) => expect(opts?.maxZoom).toBe(1));
  });

  it("a layout that lands after the first hop never moves a box mid-run; it is kept for the next cast", async () => {
    const { rerender } = render(<TopologyView hops={run} shown={[]} selected={null} onSelect={() => {}} runKey="b" />);
    await flush();
    const snake = pos();
    rerender(<TopologyView hops={run} shown={run.slice(0, 1)} selected={null} onSelect={() => {}} runKey="b" />);
    await landElk();
    expect(pos()).toEqual(snake);
    cleanup();
    render(<TopologyView hops={run} shown={[]} selected={null} onSelect={() => {}} runKey="c" />);
    await flush();
    expect(elkPlaced()).toBe(true);
  });

  it("a layout that lands after a box was dragged never moves a box", async () => {
    const hops = run.map((h) => ({ ...h, title: `${h.title} drag` }));
    const other = [...hops, H(5, "agent", "llm")];
    render(<TopologyView hops={other} shown={[]} selected={null} onSelect={() => {}} runKey="d" />);
    await flush();
    act(() => { rf.last.onNodesChange([{ type: "position", id: "agent", dragging: true, position: { x: 5, y: 5 } }]); });
    const before = pos();
    expect(before.agent).toEqual({ x: 5, y: 5 });
    await landElk();
    expect(pos()).toEqual(before);
  });

  it("reflows only after a measured supplied phone fit fails, preserving edge identity and explicit Reset", async () => {
    phoneViewport = true;
    class MeasuredResize { constructor(callback) { this.callback = callback; } observe(element) { this.callback([{ target: element, contentRect: { width: 313, height: 200 } }]); } unobserve() {} disconnect() {} }
    vi.stubGlobal("ResizeObserver", MeasuredResize);
    const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.classList.contains("tp-canvas")) return { left: 0, top: 0, x: 0, y: 0, width: 313, height: 200, right: 313, bottom: 200, toJSON() {} };
      const node = this.closest?.(".react-flow__node") || (this.classList.contains("react-flow__node") ? this : null);
      if (node) {
        const actor = node.getAttribute("data-id");
        const p = rf.last?.nodes.find((n) => n.id === actor)?.position || { x: 0, y: 0 };
        const rect = { x: rf.viewport.x + p.x * rf.viewport.zoom, y: rf.viewport.y + p.y * rf.viewport.zoom, width: 100 * rf.viewport.zoom, height: 49.5 * rf.viewport.zoom };
        return { ...rect, left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON() {} };
      }
      return { left: 0, top: 0, x: 0, y: 0, width: 0, height: 0, right: 0, bottom: 0, toJSON() {} };
    });
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.classList.contains("tp-canvas") ? 313 : 0; } });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return this.classList.contains("tp-canvas") ? 200 : 0; } });
    const widths = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    const heights = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    const computedStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation(function (...args) { const style = computedStyle.apply(this, args); if (!args[0]?.classList.contains("tp-node__name")) return style; return { getPropertyValue: (property) => property === "font-size" ? "12px" : style.getPropertyValue(property), fontSize: "12px" }; });
    const wide = [{ id: "app", x: 0, y: 220 }, { id: "as1", x: 520, y: 0 }, { id: "as2", x: 520, y: 440 }, { id: "mcp", x: 1040, y: 440 }];
    const graph = { nodes: wide, edges: [{ id: "request", source: "app", target: "as1", label: "Password grant", sourceHandle: "s-l", targetHandle: "t-r", sag: 77 }] };
    const onSelect = vi.fn();
    const shown = [];
    const rendered = render(<TopologyView graph={graph} hops={[]} shown={shown} futureEdges fitRoutes runKey="phone-supplied" onSelect={onSelect} />);
    await waitFor(() => expect(pos()).toEqual({ app: { x: 0, y: 0 }, as1: { x: 163, y: 0 }, as2: { x: 163, y: 90 }, mcp: { x: 0, y: 90 } }));
    // The compact positions precede the ResizeObserver's second frame. Wait for
    // that painted transaction, rather than sampling the old 1:1 viewport.
    await act(async () => {
      for (let frame = 0; frame < 60 && document.querySelector(".tp-canvas")?.dataset.fit !== "true"; frame += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    });
    await waitFor(() => expect(rf.viewport.zoom).toBeGreaterThanOrEqual(10 / 13));
    await waitFor(() => expect(document.querySelector(".tp-canvas")?.dataset.fit).toBe("true"));
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["request"]);
    expect(rf.last.edges[0]).toMatchObject({ sourceHandle: "s-l", targetHandle: "t-r", data: { sag: 77 } });
    expect(document.querySelectorAll(".dk-label")).toHaveLength(0); // no revelation from supplied labels
    const recorded = { n: 1, from: "app", to: "as1", verdict: "ok", title: "Recorded password grant" };
    const revealed = <TopologyView graph={graph} hops={[recorded]} shown={[recorded]} futureEdges fitRoutes runKey="phone-supplied" onSelect={onSelect} />;
    const pending = <TopologyView graph={graph} hops={[recorded]} shown={[]} futureEdges fitRoutes runKey="phone-supplied" onSelect={onSelect} />;
    rendered.rerender(pending);
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["request"]);
    expect(rf.last.edges[0]).toMatchObject({ sourceHandle: "s-l", targetHandle: "t-r", data: { sag: 77 }, className: expect.stringMatching(/tp-edge--future/) });
    await waitFor(() => expect(screen.queryByTestId("dk-label-request")).toHaveTextContent("Password grant"));
    fireEvent.click(screen.getByTestId("dk-label-request"));
    expect(onSelect).not.toHaveBeenCalled();
    rendered.rerender(revealed);
    fireEvent.click(await rendered.findByText("Password grant"));
    expect(onSelect).toHaveBeenCalledWith(1);
    const passport = rendered.getByRole("button", { name: "app: show details" });
    fireEvent.click(passport);
    expect(passport).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(passport);
    expect(passport).toHaveAttribute("aria-expanded", "false");
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["request"]);
    expect(rf.last.edges[0]).toMatchObject({ sourceHandle: "s-l", targetHandle: "t-r", data: { sag: 77 } });
    act(() => { rf.last.onNodesChange([{ type: "position", id: "app", dragging: true, position: { x: 8, y: 10 } }]); });
    fireEvent.click(rendered.getByRole("button", { name: "Reset positions" }));
    expect(pos().app).toEqual({ x: 0, y: 0 });
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["request"]);
    cleanup();
    const idless = { ...graph, edges: [
      { source: "app", target: "as1", label: "Password grant" },
      { source: "app", target: "as1", label: "Token exchange" },
    ] };
    const paired = [
      { n: 1, from: "app", to: "as1", verdict: "ok", title: "Password" },
      { n: 2, from: "app", to: "as1", verdict: "ok", title: "Exchange" },
    ];
    const parallel = render(<TopologyView graph={idless} hops={[]} shown={[]} futureEdges fitRoutes runKey="phone-idless" />);
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["hdefault-0", "hdefault-1"]);
    parallel.rerender(<TopologyView graph={idless} hops={paired} shown={paired} futureEdges fitRoutes runKey="phone-idless" onSelect={onSelect} />);
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["hdefault-0", "hdefault-1"]);
    expect(screen.getByTestId("dk-label-hdefault-0")).toHaveTextContent("Password grant");
    expect(screen.getByTestId("dk-label-hdefault-1")).toHaveTextContent("Token exchange");
    onSelect.mockClear();
    expect(await screen.findByTestId("dk-label-hdefault-1")).toHaveTextContent("Token exchange");
    fireEvent.click(screen.getByTestId("dk-label-hdefault-1"));
    expect(onSelect).toHaveBeenCalledWith(2);
    cleanup();
    const suppliedFive = { nodes: ["app", "as1", "as2", "mcp"].map((id) => ({ id })), edges: [
      { source: "app", target: "as1", label: "Password grant" },
      { source: "app", target: "as1", label: "Token exchange" },
      { source: "app", target: "as2", label: "ID-JAG redemption" },
      { source: "as2", target: "app", label: "Access token" },
      { source: "app", target: "mcp", label: "Resource request" },
    ] };
    const reversed = { n: 1, from: "as2", to: "as1", title: "Introspection response", verdict: "ok" };
    const joined = render(<TopologyView graph={suppliedFive} hops={[reversed]} shown={[]} futureEdges fitRoutes runKey="reversed-supplied" onSelect={onSelect} />);
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["hdefault-0", "hdefault-1", "hdefault-2", "hdefault-3", "hdefault-4"]);
    expect(joined.container.querySelector(".tp-canvas")).toHaveAttribute("data-evidence-routes", "h1");
    expect(screen.queryByTestId("dk-label-h1")).toBeNull();
    joined.rerender(<TopologyView graph={suppliedFive} hops={[reversed]} shown={[reversed]} futureEdges fitRoutes runKey="reversed-supplied" onSelect={onSelect} />);
    expect(rf.last.edges.map((edge) => edge.id)).toEqual(["hdefault-0", "hdefault-1", "hdefault-2", "hdefault-3", "hdefault-4", "h1"]);
    expect(screen.getByTestId("dk-label-hdefault-3")).toHaveTextContent("Access token");
    fireEvent.click(screen.getByTestId("dk-label-hdefault-2"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("dk-label-h1"));
    expect(onSelect).toHaveBeenCalledWith(1);
    cleanup();
    phoneViewport = false;
    const small = graph.nodes.map((node) => ({ ...node, x: node.x / 10, y: node.y / 10 }));
    render(<TopologyView graph={{ ...graph, nodes: small }} hops={[]} shown={shown} futureEdges fitRoutes runKey="desktop-supplied" />);
    await flush();
    // jsdom has no SVG getBBox here; desktop shows only that successful fitting keeps its coordinates.
    geometry.mockRestore();
    Object.defineProperty(HTMLElement.prototype, "clientWidth", widths);
    Object.defineProperty(HTMLElement.prototype, "clientHeight", heights);
  });

  it("keeps supplied actor captions while measured labels place all eight routes on a phone", async () => {
    phoneViewport = true;
    const graph = {
      nodes: ["browser", "idp", "bff", "agent", "mcp"].map((id, x) => ({ id, label: id, x: x * 240, y: 0, sub: `Long supplied ${id} description` })),
      edges: Array.from({ length: 8 }, (_, i) => ({ id: `request-${i}`, source: "browser", target: "bff", label: `Request ${i}` })),
    };
    render(<TopologyView graph={graph} hops={[]} shown={[]} futureEdges fitRoutes runKey="phone-captions" />);
    await waitFor(() => expect(document.querySelector(".tp-canvas")).toHaveAttribute("data-phone-grid", "3"));
    for (const id of ["bff", "agent", "mcp"]) {
      await waitFor(() => expect(document.querySelector(`[data-testid="tp-node-${id}"] .tp-node__sub`)).toHaveTextContent(PHONE_CAPTIONS[id]));
    }
    expect(rf.last.edges.filter((edge) => edge.type === "arrow")).toHaveLength(8);
    for (const edge of rf.last.edges) expect(edge.label).toBeUndefined();
  });

  it("draws only revealed arrows, lights exactly one while nothing is selected, and colours refused and held arrows", async () => {
    render(<TopologyView hops={run} shown={run.slice(0, 3)} selected={null} onSelect={() => {}} runKey="e" />);
    await flush();
    const edges = rf.last.edges;
    expect(edges.map((e) => e.id)).toEqual(["h1", "h2", "h3"]);
    expect(edges.filter((e) => /tp-edge--now/.test(e.className))).toHaveLength(1);
    expect(edges.find((e) => e.id === "h3").className).toMatch(/tp-edge--deny/);
    expect(edges.find((e) => e.id === "h2").className).toMatch(/tp-edge--warn/);
    expect(edges.find((e) => e.id === "h3").animated).toBe(true);
    const idle = rf.last.nodes.filter((n) => n.data.state === "idle").map((n) => n.id);
    expect(idle).toEqual([]);
    // a reached box carries no state at all (never data-state="0")
    expect(rf.last.nodes.every((n) => n.data.state === undefined)).toBe(true);
    expect(document.querySelector('[data-state="0"]')).toBeNull();
  });

  it("before the first arrow every box is idle", async () => {
    render(<TopologyView hops={run} shown={[]} selected={null} onSelect={() => {}} runKey="e0" />);
    await flush();
    expect(rf.last.nodes.map((n) => n.data.state)).toEqual(rf.last.nodes.map(() => "idle"));
    expect(document.querySelector('[data-state="0"]')).toBeNull();
  });

  it("ELK fails (the chunk or the layout rejects): the snake stays, every revealed arrow is drawn, nothing throws", async () => {
    elk.fail = true;
    render(<TopologyView hops={run} shown={[]} selected={null} onSelect={() => {}} runKey="x" />);
    const snake = pos();
    await landElk();
    expect(pos()).toEqual(snake);
    cleanup();
    render(<TopologyView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="x2" />);
    await landElk();
    expect(pos()).toEqual(snake);
    expect(rf.last.edges.map((e) => e.id)).toEqual(["h1", "h2", "h3", "h4"]);
    // nothing was kept from the failure: once ELK works, the next cast gets its layout
    elk.fail = false;
    cleanup();
    render(<TopologyView hops={run} shown={[]} selected={null} onSelect={() => {}} runKey="x3" />);
    await landElk();
    expect(elkPlaced()).toBe(true);
  });

  it("Reset positions puts back the kept ELK layout after a drag, and fits at most 1:1", async () => {
    render(<TopologyView hops={run} shown={run.slice(0, 1)} selected={null} onSelect={() => {}} runKey="rp" />);
    await landElk(); // too late for this run: the first arrow is drawn, so the snake stays
    expect(elkPlaced()).toBe(false);
    act(() => { rf.last.onNodesChange([{ type: "position", id: "agent", dragging: true, position: { x: 5, y: 5 } }]); });
    rf.fit.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Reset positions" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
    expect(elkPlaced()).toBe(true);
    expect(rf.fit.length).toBeGreaterThan(0);
    rf.fit.forEach((opts) => expect(opts?.maxZoom).toBe(1));
  });

  it("opening and closing a box refits at most 1:1 (FitOpen)", async () => {
    vi.useFakeTimers();
    render(<TopologyView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="fo" />);
    act(() => { vi.advanceTimersByTime(50); });
    rf.fit.length = 0;
    fireEvent.click(screen.getByRole("button", { name: /Agent.*show details/ }));
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.click(screen.getByRole("button", { name: /Agent.*show details/ }));
    act(() => { vi.advanceTimersByTime(200); });
    expect(rf.fit.length).toBeGreaterThanOrEqual(2);
    rf.fit.forEach((opts) => expect(opts?.maxZoom ?? 2).toBeLessThanOrEqual(1));
  });

  it("a box the run has not reached is idle (dimmed by fill, never by opacity)", async () => {
    render(<TopologyView hops={run} shown={run.slice(0, 1)} selected={null} onSelect={() => {}} runKey="f" />);
    await flush();
    expect(rf.last.nodes.filter((n) => n.data.state === "idle").map((n) => n.id).sort()).toEqual(["authorize", "mcp"]);
    const css = fs.readFileSync(path.join(process.cwd(), "src", "agent-run", "agent-run.css"), "utf8");
    const rules = [...css.matchAll(/\.tp-node\[data-state="idle"\][^{]*\{([^}]*)\}/g)].map((m) => m[1]).join(" ");
    expect(rules).toMatch(/border-style:\s*dashed/);
    expect(rules).not.toMatch(/opacity/);
    const edgeCss = css.replace(/\s+/g, " ");
    expect(edgeCss).toMatch(/\.tp-edge--deny [^{]*\{[^}]*stroke: var\(--status-deny\)/);
    expect(edgeCss).toMatch(/\.tp-edge--warn [^{]*\{[^}]*stroke: var\(--status-warn\)/);
  });

  it("reduced motion: the newest arrow is lit but not animated", async () => {
    motion(true);
    render(<TopologyView hops={run} shown={run.slice(0, 2)} selected={null} onSelect={() => {}} runKey="g" />);
    await flush();
    const now = rf.last.edges.find((e) => /tp-edge--now/.test(e.className));
    expect(now.id).toBe("h2");
    expect(now.animated).toBe(false);
  });

  it("every fit option it hands React Flow is at most 1:1, and the wheel scrolls the page", async () => {
    render(<TopologyView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="h" />);
    await flush();
    expect(rf.last.fitViewOptions.maxZoom).toBe(1);
    expect(rf.last.zoomOnScroll).toBe(false);
    expect(rf.last.preventScrolling).toBe(false);
  });
});

describe("refits", () => {
  it("the first observed canvas is fitted, including an actor-only supplied graph", async () => {
    vi.stubGlobal("ResizeObserver", class { constructor(cb) { this.cb = cb; } observe() { this.cb([{ contentRect: { width: 305, height: 200 } }]); } unobserve() {} disconnect() {} });
    const fit = vi.fn();
    function Probe() {
      const ref = useContainerFit(fit);
      return <div ref={(el) => { ref.current = el; if (el) { Object.defineProperty(el, "clientWidth", { value: 305 }); Object.defineProperty(el, "clientHeight", { value: 200 }); } }} />;
    }
    render(<Probe />);
    await waitFor(() => expect(fit).toHaveBeenCalledOnce());
    expect(fit.mock.calls[0][0]).toMatchObject({ maxZoom: 1, duration: 0 });
  });

  it("the refit on resize, fold or full screen (useContainerFit) stays at 1:1", async () => {
    let observed = null;
    vi.stubGlobal("ResizeObserver", class { constructor(cb) { observed = cb; } observe() {} unobserve() {} disconnect() {} });
    const fit = vi.fn();
    function Probe() {
      const ref = useContainerFit(fit);
      const set = useRef(false);
      return <div ref={(el) => { ref.current = el; if (el && !set.current) { set.current = true; Object.defineProperty(el, "clientWidth", { value: 300 }); Object.defineProperty(el, "clientHeight", { value: 200 }); } }} />;
    }
    render(<Probe />);
    await act(async () => { observed([{ contentRect: { width: 300, height: 200 } }]); });
    await waitFor(() => expect(fit).toHaveBeenCalledOnce());
    await act(async () => { observed([{ contentRect: { width: 600, height: 200 } }]); });
    await waitFor(() => expect(fit).toHaveBeenCalledTimes(2));
    expect(fit.mock.calls[1][0].maxZoom).toBe(1);
  });

  it("Flow refits when a new box joins, at most 1:1, unless the visitor zoomed or panned during this run", async () => {
    vi.useFakeTimers();
    const hops = [H(1, "agent", "gateway"), H(2, "gateway", "mcp"), H(3, "mcp", "api")];
    const view = (shown, runKey = "r1") => <FlowView hops={hops} shown={shown} runKey={runKey} controls={{ revealed: shown.length, total: hops.length }} />;
    const ids = () => rf.last.nodes.map((n) => n.id).sort();
    const { rerender } = render(view(hops.slice(0, 1)));
    act(() => { vi.advanceTimersByTime(200); });
    expect(ids()).toEqual(["agent", "gateway"]);
    rf.fit.length = 0;
    rerender(view(hops.slice(0, 2)));
    act(() => { vi.advanceTimersByTime(200); });
    // every box of the revealed hops is on the canvas, and the refit covers all of them (no `nodes` filter)
    expect(ids()).toEqual(["agent", "gateway", "mcp"]);
    expect(rf.fit.length).toBeGreaterThan(0);
    rf.fit.forEach((opts) => expect(opts.nodes).toBeUndefined());
    rf.fit.forEach((opts) => expect(opts.maxZoom).toBe(1));
    rf.fit.length = 0;
    act(() => { rf.last.onMoveStart?.(new MouseEvent("wheel"), { x: 0, y: 0, zoom: 1 }); });
    rerender(view(hops.slice(0, 3)));
    act(() => { vi.advanceTimersByTime(200); });
    expect(rf.fit).toEqual([]);
    rerender(view(hops.slice(0, 1), "r2"));
    rerender(view(hops.slice(0, 2), "r2"));
    act(() => { vi.advanceTimersByTime(200); });
    expect(rf.fit.length).toBeGreaterThan(0);
  });
});

// Mock v2 acceptance (2026-12-06), findings 1, 2 and 11: the lit arrow is its sender's lane colour (red only for primary actions and
// refusals); an arrow never hides behind a box or on top of another arrow; Reset positions sits with the canvas's own controls.
describe("Topology round 2 (mock v2 acceptance)", () => {
  const row = [H(1, "agent", "gateway"), H(2, "gateway", "authorize"), H(3, "gateway", "mcp"), H(4, "gateway", "agent"), H(5, "agent", "gateway")];
  const css = () => fs.readFileSync(path.join(process.cwd(), "src", "agent-run", "agent-run.css"), "utf8").replace(/\s+/g, " ");

  it("the lit arrow carries its sender's lane colour and the stylesheet never strokes it with the accent", async () => {
    render(<TopologyView hops={run} shown={run.slice(0, 1)} selected={null} onSelect={() => {}} runKey="lane" />);
    await flush();
    const now = rf.last.edges.find((e) => /tp-edge--now/.test(e.className));
    expect(now.style["--lane"]).toBe("var(--sq-stroke-agent, var(--lane-agent))");
    const nowRules = [...css().matchAll(/\.tp-edge--now[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join(";");
    expect(nowRules).toMatch(/stroke: var\(--lane/);
    expect(nowRules).not.toMatch(/--accent/);
    // the active label is drawn in text colour on Topology, never the accent
    expect(css()).toMatch(/\.tp-canvas \{[^}]*--dk-active: var\(--text\)/);
    // and the rule that wins inside the evidence column (.evcol .dk-label--on is accent-tinted for Flow) is overridden for Topology
    expect(css()).toMatch(/\.evcol \.tp-canvas \.dk-label--on \{ border-color: var\(--lane, var\(--text\)\); \}/);
    // the boxes of the chosen step are ringed in text colour, never the accent
    expect(css()).toMatch(/\.tp-node\[data-on="true"\] \{ outline: 2px solid color-mix\(in oklab, var\(--text\)/);
    // a refusal and a hold still win over the lane colour
    expect(css()).toMatch(/\.tp-edge\.tp-edge--deny \.react-flow__edge-path \{[^}]*stroke: var\(--status-deny\)/);
  });

  it("the light-theme lane strokes apply under the Topology canvas too (3:1 on white)", () => {
    const ev = fs.readFileSync(path.join(process.cwd(), "src", "evidence", "evidence.css"), "utf8").replace(/\s+/g, " ");
    expect(ev).toMatch(/\.sq, \.rl2, \.rl2-strip, \.tp-canvas(?:, \.flow)? \{ --sq-stroke-/);
  });

  it("adjacent vertical Console actors use their clear corridor, while replies keep their distinct detour", () => {
    const positions = {
      browser: { x: 0, y: 0 }, idp: { x: 100, y: 0 }, bff: { x: 200, y: 0 },
      gateway: { x: 0, y: 96 }, authorize: { x: 100, y: 96 }, mcp: { x: 200, y: 96 },
    };
    const steps = [H(1, "browser", "gateway"), H(2, "idp", "authorize"), H(3, "gateway", "browser")];
    const routes = routeArrows(steps, positions, { width: 100, height: 56 }, true);
    expect(routes[0]).toMatchObject({ s: "b", t: "t", straight: true });
    expect(routes[1]).toMatchObject({ s: "b", t: "t", straight: true });
    expect(routes[2]).toMatchObject({ s: "l", t: "l" });
    expect(routes[2].straight).not.toBe(true);
    // An unrelated desktop actor in the corridor must still force a detour.
    expect(routeArrows([steps[0]], { ...positions, authorize: { x: 0, y: 48 } }, { width: 100, height: 56 }, true)[0].straight).not.toBe(true);
    // The middle actor forces this short skipped-column route outside the top
    // row; its compact arc must leave the 200px panel at the readable floor.
    expect(routeArrows([H(1, "gateway", "mcp")], positions, { width: 100, height: 56 }, true, true)[0].sag).toBe(4);
    expect(routeArrows([H(1, "browser", "gateway")], { browser: { x: 50, y: 0 }, gateway: { x: 50, y: 96 }, bff: { x: 50, y: 48 } }, { width: 100, height: 56 }, true, true)[0].sag).toBe(4);
    // An ordinary compact Console is not the fixed three-column phone: retain
    // the established clearance above its taller cards and between detours.
    const desktop = routeArrows([H(1, "browser", "mcp"), H(2, "browser", "mcp")], positions, { width: 150, height: 88.5 }, true, false);
    expect(desktop[0].sag).toBe(44);
    expect(desktop[1].sag).toBe(74);
  });

  it("an arrow that would pass behind a box arcs over the row; a reply arcs under; a repeated arrow takes its own arc", async () => {
    render(<TopologyView hops={row} shown={row} selected={null} onSelect={() => {}} runKey="arc" />);
    await flush();
    const e = Object.fromEntries(rf.last.edges.map((x) => [x.id, x]));
    // agent, gateway, authorize, mcp in one row: 1 and 2 are neighbours, drawn straight
    expect([e.h1.sourceHandle, e.h1.targetHandle]).toEqual(["s-r", "t-l"]);
    expect([e.h2.sourceHandle, e.h2.targetHandle]).toEqual(["s-r", "t-l"]);
    // 3 skips authorize: over the top, deeper than the default detour
    expect([e.h3.sourceHandle, e.h3.targetHandle]).toEqual(["s-t", "t-t"]);
    expect(e.h3.data.sag).toBeGreaterThan(44);
    // 4 answers 1: under the row
    expect([e.h4.sourceHandle, e.h4.targetHandle]).toEqual(["s-b", "t-b"]);
    // 5 repeats 1 in the same direction: it must not lie on top of it
    expect([e.h5.sourceHandle, e.h5.targetHandle]).toEqual(["s-t", "t-t"]);
    // no two arrows share the same handles AND the same depth
    const keys = rf.last.edges.map((x) => `${x.source}${x.sourceHandle}>${x.target}${x.targetHandle}@${x.data?.sag ?? 0}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("the arcs follow the boxes: after ELK lands and on a drag the routes are recomputed from the live positions", async () => {
    render(<TopologyView hops={row} shown={row.slice(0, 3)} selected={null} onSelect={() => {}} runKey="arc2" />);
    await flush();
    expect(rf.last.edges.find((x) => x.id === "h3").sourceHandle).toBe("s-t");
    // the visitor drags authorize well below the row: nothing stands between gateway and mcp any more, so hop 3 is drawn straight
    act(() => { rf.last.onNodesChange([{ type: "position", id: "authorize", dragging: true, position: { x: 480, y: 600 } }]); });
    expect([rf.last.edges.find((x) => x.id === "h3").sourceHandle, rf.last.edges.find((x) => x.id === "h3").targetHandle]).toEqual(["s-r", "t-l"]);
  });

  it("Reset positions sits inside the canvas with its controls, not on a row of its own", async () => {
    render(<TopologyView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="rst" />);
    await flush();
    const btn = screen.getByRole("button", { name: "Reset positions" });
    expect(screen.getByTestId("topology-canvas").contains(btn)).toBe(true);
    expect(document.querySelector(".tp-tools")).toBeNull();
  });
});

// Owner, 2026-12-06 ("Fix both now"): every view colours a step by its SENDER's lane, in light and dark. Topology drew every arrow but the
// newest in grey with barely tinted boxes, and Flow coloured by status (green active, blue done).
describe("Topology and Flow colour every step by its sender's lane (kit round 3)", () => {
  const sheet = () => fs.readFileSync(path.join(process.cwd(), "src", "agent-run", "agent-run.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
  const rule = (sel) => [...sheet().matchAll(new RegExp(`(?:^|\\})\\s*${sel}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]).join(";");
  const lane = (id) => `var(--sq-stroke-${id}, var(--lane-${id}))`;
  const byId = () => Object.fromEntries(rf.last.edges.map((x) => [x.id, x]));
  // run: 1 agent>gateway ok, 2 gateway>authorize held, 3 gateway>mcp deny, 4 gateway>agent ok

  it("Topology: every arrow, its head and its label take the sender's lane; a refusal is deny and a hold warn", async () => {
    render(<TopologyView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="r3" />);
    await flush();
    const e = byId();
    expect(e.h1.style["--lane"]).toBe(lane("agent"));
    expect(e.h4.style["--lane"]).toBe(lane("gateway"));
    expect(e.h1.markerEnd.color).toBe(lane("agent"));
    expect(e.h4.markerEnd.color).toBe(lane("gateway"));
    expect(e.h2.markerEnd.color).toBe("var(--status-warn)");
    expect(e.h3.markerEnd.color).toBe("var(--status-deny)");
    expect(screen.getByTestId("dk-label-h1").style.getPropertyValue("--lane")).toBe(lane("agent"));
    expect(screen.getByTestId("dk-label-h4").style.getPropertyValue("--lane")).toBe(lane("gateway"));
    expect(screen.getByTestId("dk-label-h3").style.getPropertyValue("--lane")).toBe("var(--status-deny)");
    // every arrow is stroked with its --lane, not only the newest; never the muted grey
    expect(rule("\\.tp-edge \\.react-flow__edge-path")).toMatch(/stroke: var\(--lane/);
    expect(rule("\\.tp-edge \\.react-flow__edge-path")).not.toMatch(/--muted/);
    expect(rule("\\.tp-canvas \\.dk-label")).toMatch(/border-color: var\(--lane/);
    expect(rule("\\.tp-edge\\.tp-edge--deny \\.react-flow__edge-path")).toMatch(/stroke: var\(--status-deny\)/);
    expect(rule("\\.tp-edge\\.tp-edge--warn \\.react-flow__edge-path")).toMatch(/stroke: var\(--status-warn\)/);
  });

  it("Topology: the newest arrow stays lit (thicker, animated only when motion is allowed)", async () => {
    motion(true);
    render(<TopologyView hops={run} shown={run.slice(0, 1)} selected={null} onSelect={() => {}} runKey="r3m" />);
    await flush();
    expect(byId().h1.className).toMatch(/tp-edge--now/);
    expect(byId().h1.animated).toBe(false);
    expect(rule("\\.tp-edge--now \\.react-flow__edge-path")).toMatch(/stroke-width: 3\.5/);
  });

  it("Topology: each box is outlined in its own lane at 3 px, background unchanged, name in text colour", async () => {
    render(<TopologyView hops={run} shown={run.slice(0, 1)} selected={null} onSelect={() => {}} runKey="r3b" />);
    await flush();
    expect(screen.getByTestId("tp-node-gateway").style.getPropertyValue("--lane")).toBe(lane("gateway"));
    expect(screen.getByTestId("tp-node-agent").style.getPropertyValue("--lane")).toBe(lane("agent"));
    expect(screen.getByTestId("tp-node-agent").dataset.lane).toBe("agent");
    expect(rule("\\.tp-node")).toMatch(/border: 3px solid var\(--lane/);
    expect(rule("\\.tp-node")).toMatch(/background: var\(--surface\)/);
    expect(rule("\\.tp-node__name")).toMatch(/color: var\(--text\)/);
  });

  it("Flow: edges, heads and hop labels in the sender's lane; refusal deny, hold warn; no colour by progress", async () => {
    render(<FlowView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="f3" />);
    await flush();
    const e = byId();
    expect(e.h1.style.stroke).toBe(lane("agent"));
    expect(e.h4.style.stroke).toBe(lane("gateway"));
    expect(e.h1.markerEnd.color).toBe(lane("agent"));
    expect(e.h2.style.stroke).toBe("var(--status-warn)");
    expect(e.h3.style.stroke).toBe("var(--status-deny)");
    expect(e.h2.className).toMatch(/flow-edge--warn/);
    expect(e.h3.className).toMatch(/flow-edge--deny/);
    expect(screen.getByTestId("dk-label-h1").style.getPropertyValue("--lane")).toBe(lane("agent"));
    expect(screen.getByTestId("dk-label-h3").style.getPropertyValue("--lane")).toBe("var(--status-deny)");
    expect(rule("\\.flow \\.flow-edge--seen \\.react-flow__edge-path")).not.toMatch(/flow-beam-seen/);
    expect(rule("\\.flow \\.dk-label--on")).not.toMatch(/flow-beam-seen|accent/);
    // the draw-in and its packet take the same colour as the arrow they draw
    expect(anim.last.colorFor(0)).toBe(lane("agent"));
    expect(anim.last.colorFor(2)).toBe("var(--status-deny)");
  });

  it("Flow: each box keeps its dark fill (standard 4.4) and gains a 3 px outline in its own lane; status keeps its ring", async () => {
    render(<FlowView hops={run} shown={run} selected={null} onSelect={() => {}} runKey="f3b" />);
    await flush();
    expect(screen.getByTestId("tp-node-gateway").style.getPropertyValue("--lane")).toBe(lane("gateway"));
    expect(rule("\\.flow \\.fnode")).toMatch(/border: 3px solid var\(--lane/);
    expect(rule("\\.flow \\.fnode")).toMatch(/background: var\(--box-dark\)/);
    expect(rule('\\.flow \\.fnode\\[data-state="deny"\\]')).toMatch(/--status-deny/);
  });
});
