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

export type BuiltinThemeId = "noche" | "dia" | "bosque" | "tinta" | "arena" | "brasa" | "marea" | "grafito" | "ciruela" | "contraste";
/** Un tema incluido o uno propio ("custom-…"). */
export type ThemeId = string;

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

export const THEMES: Record<BuiltinThemeId, Theme> = {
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
  arena: {
    id: "arena",
    name: "Arena",
    dark: false,
    ui: { bg: "#f6efe3", chrome: "#ece3d3", fg: "#2b2620", muted: "#6e6456", line: "#ddd1bd", sel: "#eadcc2", accent: "#c26a2e", onAccent: "#ffffff" },
    terminal: {
      background: "#f6efe3", foreground: "#2b2620", cursor: "#c26a2e", cursorAccent: "#f6efe3",
      selectionBackground: "#c26a2e33",
      ...ansi(["#2b2620", "#b23a2f", "#4d7a2a", "#9a6a00", "#2f5f99", "#8a3f8f", "#1f7a74", "#857a6a",
               "#6e6456", "#d0503f", "#62973a", "#b88310", "#4479b8", "#a656ab", "#2a968e", "#b3a893"]),
    },
  },
  brasa: {
    id: "brasa",
    name: "Brasa",
    dark: true,
    ui: { bg: "#1a1412", chrome: "#130f0d", fg: "#f1e6df", muted: "#a8968b", line: "#33261f", sel: "#2d201a", accent: "#ff9a5c", onAccent: "#1a1412" },
    terminal: {
      background: "#1a1412", foreground: "#f1e6df", cursor: "#ff9a5c", cursorAccent: "#1a1412",
      selectionBackground: "#ff9a5c40",
      ...ansi(["#251c18", "#ff6b5e", "#b5d67a", "#ffc56b", "#7fa9e8", "#e59ad0", "#79d3c0", "#d8cbc2",
               "#57463c", "#ff8f84", "#cbe79b", "#ffd896", "#a3c3f2", "#f0b9e0", "#9fe4d6", "#fff6f0"]),
    },
  },
  marea: {
    id: "marea",
    name: "Marea",
    dark: true,
    ui: { bg: "#0d1b1f", chrome: "#091417", fg: "#dcefef", muted: "#88a6a8", line: "#1b3136", sel: "#16303a", accent: "#4fd1c5", onAccent: "#071214" },
    terminal: {
      background: "#0d1b1f", foreground: "#dcefef", cursor: "#4fd1c5", cursorAccent: "#0d1b1f",
      selectionBackground: "#4fd1c540",
      ...ansi(["#14272c", "#f2777a", "#8fd694", "#f0c674", "#6cb6ff", "#b9a3ff", "#4fd1c5", "#bcd3d4",
               "#35545a", "#f79a9c", "#adebb1", "#f6d89a", "#99ccff", "#d0c2ff", "#7fe3da", "#f2fbfb"]),
    },
  },
  grafito: {
    id: "grafito",
    name: "Grafito",
    dark: true,
    ui: { bg: "#1b1b1d", chrome: "#141416", fg: "#e4e4e7", muted: "#9b9ba3", line: "#2c2c31", sel: "#2a2a30", accent: "#d4d4d8", onAccent: "#141416" },
    terminal: {
      background: "#1b1b1d", foreground: "#e4e4e7", cursor: "#f4f4f5", cursorAccent: "#1b1b1d",
      selectionBackground: "#ffffff30",
      ...ansi(["#242427", "#e07a7a", "#9ccc8a", "#d9c27a", "#8aa9d6", "#b9a0cf", "#86c4c0", "#c8c8cd",
               "#4a4a52", "#eb9a9a", "#b6dda7", "#e6d49e", "#a8c0e3", "#cdb9df", "#a5d6d2", "#fafafa"]),
    },
  },
  ciruela: {
    id: "ciruela",
    name: "Ciruela",
    dark: true,
    ui: { bg: "#1c1420", chrome: "#150f18", fg: "#f0e4f2", muted: "#a894ad", line: "#33243a", sel: "#2e2036", accent: "#f472b6", onAccent: "#1c1420" },
    terminal: {
      background: "#1c1420", foreground: "#f0e4f2", cursor: "#f472b6", cursorAccent: "#1c1420",
      selectionBackground: "#f472b640",
      ...ansi(["#271c2c", "#ff7a93", "#9fe0a0", "#ffcf7a", "#8ab4ff", "#f472b6", "#7adbd0", "#d6c8da",
               "#56425d", "#ff9fb2", "#bdeebe", "#ffdea0", "#adc9ff", "#f89cca", "#a1e8e0", "#fff5fb"]),
    },
  },
  contraste: {
    id: "contraste",
    name: "Alto contraste",
    dark: true,
    ui: { bg: "#000000", chrome: "#0a0a0a", fg: "#ffffff", muted: "#c8c8c8", line: "#3a3a3a", sel: "#262626", accent: "#ffd400", onAccent: "#000000" },
    terminal: {
      background: "#000000", foreground: "#ffffff", cursor: "#ffd400", cursorAccent: "#000000",
      selectionBackground: "#ffd40060",
      ...ansi(["#000000", "#ff5555", "#55ff55", "#ffff55", "#5c9dff", "#ff66ff", "#55ffff", "#e5e5e5",
               "#7f7f7f", "#ff8080", "#80ff80", "#ffff99", "#8fbcff", "#ff99ff", "#99ffff", "#ffffff"]),
    },
  },
};

export const THEME_IDS = Object.keys(THEMES) as ThemeId[];

export const ANSI_KEYS = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow",
  "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

/** Tema propio: una copia editable de uno incluido. */
export interface CustomTheme {
  id: string;
  name: string;
  dark: boolean;
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  accent: string;
  /** Los 16 colores ANSI, en el orden de ANSI_KEYS. */
  ansi: string[];
}

const HEX = /^#[0-9a-f]{6}$/i;

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Mezcla dos colores #rrggbb (t = 0 → a, t = 1 → b). */
export function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const c = (x: number, y: number) => Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
  return `#${c(r1, r2)}${c(g1, g2)}${c(b1, b2)}`;
}

/** Color con transparencia (0–1) a partir de #rrggbb. */
export function withAlpha(hex: string, alpha: number): string {
  if (alpha >= 1 || !HEX.test(hex)) return hex;
  const [r, g, b] = rgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, alpha).toFixed(2)})`;
}

const toHex = (c: string | undefined, fallback: string) => (c && HEX.test(c.slice(0, 7)) ? c.slice(0, 7).toLowerCase() : fallback);

/** Crea un tema propio a partir de otro (incluido o propio). */
export function customFrom(base: Theme, id: string, name: string): CustomTheme {
  const term = base.terminal as Record<string, string | undefined>;
  return {
    id,
    name,
    dark: base.dark,
    background: toHex(term.background, base.ui.bg),
    foreground: toHex(term.foreground, base.ui.fg),
    cursor: toHex(term.cursor, base.ui.accent),
    selection: toHex(term.selectionBackground, base.ui.accent),
    accent: base.ui.accent,
    ansi: ANSI_KEYS.map((k) => toHex(term[k], base.ui.fg)),
  };
}

/** Valida un tema propio guardado; null si está roto. */
export function sanitizeCustom(raw: unknown): CustomTheme | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id.startsWith("custom-")) return null;
  const c = (v: unknown, f: string) => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : f);
  const dark = r.dark !== false;
  const fallback = THEMES[dark ? "noche" : "dia"];
  const base = customFrom(fallback, r.id, "");
  const ansiIn = Array.isArray(r.ansi) ? r.ansi : [];
  return {
    id: r.id.slice(0, 40),
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 40) : "Mi tema",
    dark,
    background: c(r.background, base.background),
    foreground: c(r.foreground, base.foreground),
    cursor: c(r.cursor, base.cursor),
    selection: c(r.selection, base.selection),
    accent: c(r.accent, base.accent),
    ansi: base.ansi.map((f, i) => c(ansiIn[i], f)),
  };
}

/** Convierte un tema propio en un tema completo (interfaz + terminal). */
export function fromCustom(c: CustomTheme): Theme {
  const ink = c.dark ? "#000000" : "#ffffff";
  const terminal: ITheme = {
    background: c.background,
    foreground: c.foreground,
    cursor: c.cursor,
    cursorAccent: c.background,
    selectionBackground: `${c.selection}55`,
  };
  ANSI_KEYS.forEach((k, i) => (terminal[k] = c.ansi[i]));
  return {
    id: c.id,
    name: c.name,
    dark: c.dark,
    ui: {
      bg: c.background,
      chrome: mix(c.background, ink, c.dark ? 0.25 : 0.05),
      fg: c.foreground,
      muted: mix(c.foreground, c.background, 0.38),
      line: mix(c.background, c.foreground, 0.12),
      sel: mix(c.background, c.accent, 0.14),
      accent: c.accent,
      onAccent: c.dark ? mix(c.background, "#000000", 0.2) : "#ffffff",
    },
    terminal,
  };
}

/** Busca un tema por id entre los incluidos y los propios (si no existe, Morph Noche). */
export function resolveTheme(id: ThemeId, custom: CustomTheme[] = []): Theme {
  if (id in THEMES) return THEMES[id as BuiltinThemeId];
  const c = custom.find((x) => x.id === id);
  return c ? fromCustom(c) : THEMES.noche;
}

/** Tema de la terminal con el fondo transparente según la opacidad. */
export function terminalTheme(theme: Theme, opacity = 1): ITheme {
  if (opacity >= 1) return theme.terminal;
  return { ...theme.terminal, background: withAlpha(theme.ui.bg, opacity) };
}

/** Color y subrayado de lo que escribes, para el campo de la vista de chat (igual que en el shell). */
export function inputTextStyle(theme: Theme, opts: { highlight: boolean; underline: boolean; color: string }): { color: string; decoration: string } {
  const ansi = theme.terminal[opts.color as keyof ITheme];
  return {
    color: opts.highlight && typeof ansi === "string" ? ansi : String(theme.terminal.foreground ?? theme.ui.fg),
    decoration: opts.underline ? "underline" : "none",
  };
}

export function applyUiTheme(theme: Theme, opacity = 1, root: HTMLElement = document.documentElement): void {
  for (const [k, v] of Object.entries(theme.ui)) root.style.setProperty(`--${k}`, v);
  // Superficies de la ventana: se vuelven translúcidas con la opacidad.
  root.style.setProperty("--bg-win", withAlpha(theme.ui.bg, opacity));
  root.style.setProperty("--chrome-win", withAlpha(theme.ui.chrome, Math.min(1, opacity + 0.06)));
  ANSI_KEYS.forEach((k, i) => root.style.setProperty(`--ansi-${i}`, String(theme.terminal[k] ?? "")));
  root.style.colorScheme = theme.dark ? "dark" : "light";
  document.body?.classList.toggle("translucent", opacity < 1);
}
