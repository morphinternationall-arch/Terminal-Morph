import type { ITheme } from "@xterm/xterm";

/** Colores de la interfaz (barra de pestañas, divisores, ajustes). */
export interface UiColors {
  bg: string;
  chrome: string;
  fg: string;
  muted: string;
  line: string;
  sel: string;
  accent: string;
  onAccent: string;
}

export interface Theme {
  id: ThemeId;
  name: string;
  dark: boolean;
  ui: UiColors;
  terminal: ITheme;
}

export type ThemeId = "noche" | "dia" | "bosque" | "tinta";

function ansi(c: string[]): Partial<ITheme> {
  const keys = [
    "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
    "brightBlack", "brightRed", "brightGreen", "brightYellow",
    "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
  ] as const;
  const out: Partial<ITheme> = {};
  keys.forEach((k, i) => (out[k] = c[i]));
  return out;
}

export const THEMES: Record<ThemeId, Theme> = {
  noche: {
    id: "noche",
    name: "Morph Noche",
    dark: true,
    ui: { bg: "#15161d", chrome: "#101118", fg: "#e6e7ee", muted: "#9a9db0", line: "#272938", sel: "#22243a", accent: "#a78bfa", onAccent: "#14121f" },
    terminal: {
      background: "#15161d", foreground: "#e6e7ee", cursor: "#a78bfa", cursorAccent: "#15161d",
      selectionBackground: "#a78bfa47",
      ...ansi(["#1d1f2a", "#ff7a85", "#6fe3a2", "#f5c26b", "#7aa7ff", "#c4a5ff", "#5eead4", "#c9cbd8",
               "#4a4e63", "#ff9aa3", "#94f0bd", "#ffd896", "#a1c2ff", "#d9c6ff", "#8ef3e1", "#ffffff"]),
    },
  },
  dia: {
    id: "dia",
    name: "Morph Día",
    dark: false,
    ui: { bg: "#fbfaf7", chrome: "#f1efe9", fg: "#1d1e26", muted: "#5c5f70", line: "#dedbd2", sel: "#e8e4f7", accent: "#7c5cf0", onAccent: "#ffffff" },
    terminal: {
      background: "#fbfaf7", foreground: "#1d1e26", cursor: "#7c5cf0", cursorAccent: "#fbfaf7",
      selectionBackground: "#7c5cf033",
      ...ansi(["#1d1e26", "#c4314b", "#15803d", "#a35d00", "#2856c9", "#7c3aed", "#0e7c86", "#8a8c99",
               "#5c5f70", "#e0475f", "#1f9a4c", "#c27400", "#3b6fe6", "#9358f5", "#12949f", "#b9bac4"]),
    },
  },
  bosque: {
    id: "bosque",
    name: "Bosque",
    dark: true,
    ui: { bg: "#14201b", chrome: "#0f1915", fg: "#e3efe8", muted: "#93a99d", line: "#24352d", sel: "#1e3329", accent: "#7ee2a8", onAccent: "#0f1915" },
    terminal: {
      background: "#14201b", foreground: "#e3efe8", cursor: "#7ee2a8", cursorAccent: "#14201b",
      selectionBackground: "#7ee2a840",
      ...ansi(["#1c2b24", "#f08a7e", "#7ee2a8", "#e8c46a", "#7fb3e6", "#d3a6e0", "#6fd6c6", "#c4d3ca",
               "#3d5248", "#f7a89e", "#a2f0c2", "#f2d68e", "#a3cbf0", "#e2c2ec", "#95e6da", "#f1f7f3"]),
    },
  },
  tinta: {
    id: "tinta",
    name: "Tinta",
    dark: true,
    ui: { bg: "#0f1626", chrome: "#0b111e", fg: "#e2e8f5", muted: "#94a0ba", line: "#1f2a42", sel: "#1b2640", accent: "#7cb0ff", onAccent: "#0b111e" },
    terminal: {
      background: "#0f1626", foreground: "#e2e8f5", cursor: "#7cb0ff", cursorAccent: "#0f1626",
      selectionBackground: "#7cb0ff40",
      ...ansi(["#18223a", "#ff8b8b", "#8fe3a8", "#f0b86e", "#7cb0ff", "#c7a2ff", "#6fd6c6", "#c2cbe0",
               "#3a4766", "#ffabab", "#b0eec3", "#f6cf98", "#a5c8ff", "#dbc2ff", "#95e3d7", "#ffffff"]),
    },
  },
};

export const THEME_IDS = Object.keys(THEMES) as ThemeId[];

export function applyUiTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  for (const [k, v] of Object.entries(theme.ui)) root.style.setProperty(`--${k}`, v);
  root.style.colorScheme = theme.dark ? "dark" : "light";
}
