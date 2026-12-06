import { BrowserWindow, ipcMain, type IpcMainEvent } from "electron";

import { macosButtonPosition } from "./main-window-chrome";
import { buttonPlace } from "./window-button-place";

// macOS: the page shows, hides and moves the window's own buttons so they ride
// with the sidebar. Showing them again puts them back at their default place,
// so the last place the page asked for is applied once more.
export function registerWindowButtonsIpc(
  windowOf: (event: IpcMainEvent) => BrowserWindow | null
) {
  const places = new WeakMap<BrowserWindow, { x: unknown; y: unknown }>();
  const base = macosButtonPosition("workspace");

  function place(window: BrowserWindow) {
    const wanted = places.get(window);
    window.setWindowButtonPosition(buttonPlace(base, wanted?.x, wanted?.y));
  }

  ipcMain.on("window:set-buttons-offset", (event, x: unknown, y: unknown) => {
    if (process.platform !== "darwin") return;
    const window = windowOf(event);
    if (!window) return;
    places.set(window, { x, y });
    place(window);
  });

  ipcMain.on("window:set-buttons-visible", (event, visible: unknown) => {
    if (process.platform !== "darwin" || typeof visible !== "boolean") return;
    const window = windowOf(event);
    if (!window) return;
    window.setWindowButtonVisibility(visible);
    if (visible) place(window);
  });
}
