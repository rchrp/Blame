import type { BrowserWindowConstructorOptions } from "electron";

import type { MainWindowRole } from "./main-window-presentation";

// The middle of the row the buttons sit in: the project selector (36px, 8px
// down, the page panel's top edge) and the 44px drag strip of the compact
// window.
const macosButtonPositions: Record<MainWindowRole, { x: number; y: number }> = {
  compact: { x: 15, y: 15 },
  workspace: { x: 18, y: 19 },
};

export function macosButtonPosition(role: MainWindowRole) {
  return macosButtonPositions[role];
}

// macOS keeps its own window buttons, over the page: titleBarOverlay tells
// the page how much room they take (env(titlebar-area-x), 0 in full screen).
// Windows and Linux have no frame, and the page draws the buttons.
export function mainWindowChrome(input: {
  linuxIcon: string;
  platform: NodeJS.Platform;
  role: MainWindowRole;
}): BrowserWindowConstructorOptions {
  if (input.platform === "darwin") {
    return {
      titleBarOverlay: true,
      titleBarStyle: "hidden",
      trafficLightPosition: macosButtonPositions[input.role],
      vibrancy: "under-window",
      visualEffectState: "active",
    };
  }
  if (input.platform === "win32") {
    return { backgroundMaterial: "acrylic", frame: false };
  }
  // The taskbar takes the icon from blame.desktop when it is installed. An
  // AppImage run without one still shows Blame's icon where the window's own
  // icon is read: X11, and Wayland compositors with xdg-toplevel-icon (KDE).
  return { frame: false, icon: input.linuxIcon, transparent: true };
}
