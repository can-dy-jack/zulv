import type { DiffMode } from "./DiffView.tsx";

const KEY = "zulv.diff.mode";

export function loadDiffMode(): DiffMode {
  try {
    return localStorage.getItem(KEY) === "split" ? "split" : "unified";
  } catch {
    return "unified";
  }
}

export function saveDiffMode(mode: DiffMode): void {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // 存不下就算了:只是下次不记得
  }
}
