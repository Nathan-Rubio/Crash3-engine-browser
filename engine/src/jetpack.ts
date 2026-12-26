// The jetpack's up and down (levels 12, 1A and 07). The game has its own option for them, "PAD: FLIGHT" / "PAD: DIRECT"
// in the pause menu's Options (DispC states 14 and 15, shown only in those levels): bit 0 of the GOOL global g[32]
// (8006CBF0), which the jetpack script WiliC reads as the sign of its up and down (code 18C: v102 = 8 or −8). The
// original starts on FLIGHT, a plane's controls: up dives. The user asked for DIRECT as this engine's default, where up
// goes up; the pages' menus choose between the two, and the choice is kept in this browser.
import type { WorldView } from "./worldview.ts";

const KEY = "crash3-engine.jetpack";

/** Whether the player has the direct controls (the default) rather than the original's. */
export function jetpackDirect(): boolean {
  return localStorage.getItem(KEY) !== "flight";
}

/** Ties a page's list (values "direct" / "flight") to the setting; `view` gives the page's 3D view, once it has one. */
export function jetpackChoice(list: HTMLSelectElement, view: () => WorldView | null): void {
  list.value = jetpackDirect() ? "direct" : "flight";
  list.addEventListener("change", () => {
    localStorage.setItem(KEY, list.value);
    const v = view();
    if (v) v.jetpackDirect = jetpackDirect();
  });
}

/** Gives a new view the setting, and follows a change made in the game's own Options. */
export function jetpackFollow(list: HTMLSelectElement, view: WorldView): void {
  view.jetpackDirect = jetpackDirect();
  view.onJetpackChange = (direct) => {
    list.value = direct ? "direct" : "flight";
    localStorage.setItem(KEY, list.value);
  };
}
