import { describe, expect, it } from "vite-plus/test";
import {
  activate,
  addTerminal,
  adoptTerminals,
  closeSurfaces,
  closeTargets,
  EMPTY_RIGHT_PANEL,
  focusPane,
  moveSurface,
  nextTerminalId,
  openDiff,
  openFile,
  parseRightPanelState,
  removeTerminal,
  setOpen,
  splitTerminal,
  terminalsOf,
  toggleTerminal,
  type RightPanelState,
} from "./rightPanelState.ts";

const ids = (state: RightPanelState) => state.surfaces.map((surface) => surface.id);

describe("right panel", () => {
  it("opens new terminals as new tabs and makes them active", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    state = addTerminal(state, "term-2");
    expect(ids(state)).toEqual(["terminal:term-1", "terminal:term-2"]);
    expect(state.activeId).toBe("terminal:term-2");
    expect(state.open).toBe(true);
  });

  it("keeps a single file tab: opening another file replaces it and switches to it", () => {
    let state = openFile(addTerminal(EMPTY_RIGHT_PANEL, "term-1"), { path: "a.ts", line: null }, 1);
    state = activate(state, "terminal:term-1");
    state = openFile(state, { path: "src/b.ts", line: 12 }, 2);
    expect(ids(state)).toEqual(["terminal:term-1", "file"]);
    expect(state.activeId).toBe("file");
    expect(state.surfaces[1]).toEqual({
      kind: "file",
      id: "file",
      path: "src/b.ts",
      line: 12,
      openedAt: 2,
    });
    expect(openFile({ ...state, open: false }, { path: "c.ts", line: null }, 3).open).toBe(true);
  });

  it("restores a file tab from storage, dropping bad paths and lines", () => {
    expect(
      parseRightPanelState({
        surfaces: [{ kind: "file", id: "file", path: "src/a.ts", line: 3, openedAt: 99 }],
      }).surfaces,
    ).toEqual([{ kind: "file", id: "file", path: "src/a.ts", line: 3, openedAt: 0 }]);
    expect(
      parseRightPanelState({ surfaces: [{ kind: "file", path: "a.ts", line: -1 }] }).surfaces,
    ).toEqual([{ kind: "file", id: "file", path: "a.ts", line: null, openedAt: 0 }]);
    expect(parseRightPanelState({ surfaces: [{ kind: "file", path: "" }] }).surfaces).toEqual([]);
  });

  it("keeps a single diff tab and only changes its scope", () => {
    let state = openDiff(addTerminal(EMPTY_RIGHT_PANEL, "term-1"), { kind: "latest" });
    state = activate(state, "terminal:term-1");
    state = openDiff(state, { kind: "turn", runId: "r1" });
    expect(ids(state)).toEqual(["terminal:term-1", "diff"]);
    expect(state.activeId).toBe("diff");
    expect(state.surfaces[1]).toMatchObject({ scope: { kind: "turn", runId: "r1" } });
  });

  it("picks the lowest unused terminal number", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    state = addTerminal(state, "term-3");
    expect(nextTerminalId(state)).toBe("term-2");
    expect(nextTerminalId(state, ["term-2"])).toBe("term-4");
    expect(nextTerminalId(EMPTY_RIGHT_PANEL)).toBe("term-1");
  });

  it("activates the right neighbour after closing the active tab, else the left one", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    state = addTerminal(state, "term-2");
    state = addTerminal(state, "term-3");
    state = activate(state, "terminal:term-2");
    state = closeSurfaces(state, ["terminal:term-2"]);
    expect(state.activeId).toBe("terminal:term-3");
    state = closeSurfaces(state, ["terminal:term-3"]);
    expect(state.activeId).toBe("terminal:term-1");
  });

  it("closes the panel when the last tab goes, and opens to the empty list next time", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    state = { ...state, maximized: true };
    state = closeSurfaces(state, ["terminal:term-1"]);
    expect(state).toMatchObject({ open: false, maximized: false, activeId: null, surfaces: [] });
    expect(setOpen(state, true)).toMatchObject({ open: true, activeId: null });
  });

  it("works out what close others / to the right / all would close", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    state = openDiff(state, { kind: "latest" });
    state = addTerminal(state, "term-2");
    expect(closeTargets(state, "diff", "others")).toEqual(["terminal:term-1", "terminal:term-2"]);
    expect(closeTargets(state, "diff", "right")).toEqual(["terminal:term-2"]);
    expect(closeTargets(state, "diff", "all")).toHaveLength(3);
    expect(terminalsOf(state, closeTargets(state, "diff", "all"))).toEqual(["term-1", "term-2"]);
  });

  it("reorders tabs by dragging one onto another", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    state = openDiff(state, { kind: "latest" });
    state = addTerminal(state, "term-2");
    expect(ids(moveSurface(state, "terminal:term-2", "terminal:term-1"))).toEqual([
      "terminal:term-2",
      "terminal:term-1",
      "diff",
    ]);
    expect(ids(moveSurface(state, "terminal:term-1", "terminal:term-2"))).toEqual([
      "diff",
      "terminal:term-2",
      "terminal:term-1",
    ]);
  });

  it("splits a terminal tab up to four panes and removes panes one by one", () => {
    let state = addTerminal(EMPTY_RIGHT_PANEL, "term-1");
    const tab = "terminal:term-1";
    state = splitTerminal(state, tab, "term-2", "vertical");
    state = focusPane(state, tab, "term-1");
    state = splitTerminal(state, tab, "term-3", "vertical");
    state = splitTerminal(state, tab, "term-4", "vertical");
    state = splitTerminal(state, tab, "term-5", "vertical");
    expect(state.surfaces[0]).toMatchObject({
      terminalIds: ["term-1", "term-3", "term-4", "term-2"],
      activeTerminalId: "term-4",
      split: "vertical",
    });
    state = removeTerminal(state, "term-4");
    expect(state.surfaces[0]).toMatchObject({
      terminalIds: ["term-1", "term-3", "term-2"],
      activeTerminalId: "term-2",
    });
    for (const id of ["term-1", "term-3", "term-2"]) state = removeTerminal(state, id);
    expect(state.surfaces).toEqual([]);
    expect(state.open).toBe(false);
  });

  it("toggles the terminal: collapse when showing one, otherwise show the last or a new one", () => {
    let state = toggleTerminal(EMPTY_RIGHT_PANEL, "term-1");
    expect(state).toMatchObject({ open: true, activeId: "terminal:term-1" });
    state = toggleTerminal(state, "term-2");
    expect(state.open).toBe(false);
    state = openDiff(state, { kind: "latest" });
    state = toggleTerminal(state, "term-2");
    expect(state).toMatchObject({ open: true, activeId: "terminal:term-1" });
    expect(state.surfaces).toHaveLength(2);
  });

  it("adopts live server terminals that have no tab without changing what is shown", () => {
    const state = adoptTerminals(openDiff(EMPTY_RIGHT_PANEL, { kind: "latest" }), [
      "term-1",
      "term-2",
    ]);
    expect(ids(state)).toEqual(["diff", "terminal:term-1", "terminal:term-2"]);
    expect(state.activeId).toBe("diff");
    expect(adoptTerminals(state, ["term-1"])).toBe(state);
    const closed = adoptTerminals(EMPTY_RIGHT_PANEL, ["term-1"]);
    expect(closed).toMatchObject({ open: false, activeId: null });
    expect(setOpen(closed, true)).toMatchObject({ open: true, activeId: "terminal:term-1" });
  });

  it("drops what it cannot read back", () => {
    expect(parseRightPanelState(null)).toEqual(EMPTY_RIGHT_PANEL);
    expect(
      parseRightPanelState({
        open: true,
        activeId: "gone",
        maximized: true,
        surfaces: [
          { kind: "terminal", id: "terminal:term-1", terminalIds: ["term-1", "../x"] },
          { kind: "terminal", id: "terminal:term-1", terminalIds: ["term-9"] },
          { kind: "diff", scope: { kind: "nope" } },
          { kind: "browser", id: "b" },
        ],
      }),
    ).toEqual({
      open: true,
      activeId: null,
      maximized: true,
      surfaces: [
        {
          kind: "terminal",
          id: "terminal:term-1",
          terminalIds: ["term-1"],
          activeTerminalId: "term-1",
          split: "horizontal",
        },
        { kind: "diff", id: "diff", scope: { kind: "latest" } },
      ],
    });
  });
});
