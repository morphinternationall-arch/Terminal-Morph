import { detectLang, type Lang } from "./i18n";
import { THEMES, type ThemeId } from "./themes";

export type CursorStyle = "block" | "bar" | "underline";

export interface Settings {
  theme: ThemeId;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  optionAsMeta: boolean;
  scrollback: number;
  highlightInput: boolean;
  language: Lang;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "noche",
  fontFamily: "JetBrains Mono",
  fontSize: 14,
  lineHeight: 1.2,
  cursorStyle: "bar",
  cursorBlink: true,
  optionAsMeta: true,
  scrollback: 10000,
  highlightInput: true,
  language: detectLang(),
};

export const FONT_SIZE = { min: 9, max: 32 } as const;
const STORAGE_KEY = "terminal-morph.settings.v1";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Limpia valores guardados: si algo viene roto se usa el valor por defecto. */
export function sanitize(raw: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return s;
  // Ajustes guardados antes de que existiera el idioma: se queda en español.
  const lang = (raw as Record<string, unknown>).language;
  s.language = lang === "es" || lang === "en" ? lang : "es";
  const r = raw as Record<string, unknown>;
  if (typeof r.theme === "string" && r.theme in THEMES) s.theme = r.theme as ThemeId;
  if (typeof r.fontFamily === "string" && r.fontFamily.trim()) s.fontFamily = r.fontFamily.trim().slice(0, 80);
  if (typeof r.fontSize === "number" && Number.isFinite(r.fontSize)) s.fontSize = clamp(Math.round(r.fontSize), FONT_SIZE.min, FONT_SIZE.max);
  if (typeof r.lineHeight === "number" && Number.isFinite(r.lineHeight)) s.lineHeight = clamp(Math.round(r.lineHeight * 20) / 20, 1, 2);
  if (r.cursorStyle === "block" || r.cursorStyle === "bar" || r.cursorStyle === "underline") s.cursorStyle = r.cursorStyle;
  if (typeof r.cursorBlink === "boolean") s.cursorBlink = r.cursorBlink;
  if (typeof r.optionAsMeta === "boolean") s.optionAsMeta = r.optionAsMeta;
  if (typeof r.highlightInput === "boolean") s.highlightInput = r.highlightInput;
  if (typeof r.scrollback === "number" && Number.isFinite(r.scrollback)) s.scrollback = clamp(Math.round(r.scrollback), 1000, 100000);
  return s;
}

/** Nombre CSS de la fuente con alternativas de sistema. */
export function fontStack(family: string): string {
  const quoted = family.includes(",") ? family : `"${family.replace(/"/g, "")}"`;
  return `${quoted}, "SF Mono", Menlo, ui-monospace, monospace`;
}

type Listener = (s: Settings) => void;

export class SettingsStore {
  private value: Settings;
  private listeners = new Set<Listener>();

  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | null = globalThis.localStorage ?? null) {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? "null");
    } catch {
      parsed = null;
    }
    this.value = sanitize(parsed);
  }

  get(): Settings {
    return this.value;
  }

  update(patch: Partial<Settings>): void {
    this.value = sanitize({ ...this.value, ...patch });
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.value));
    } catch {
      /* sin almacenamiento disponible: los ajustes duran hasta cerrar */
    }
    this.listeners.forEach((l) => l(this.value));
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}
