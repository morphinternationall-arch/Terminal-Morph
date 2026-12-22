import { detectLang, type Lang } from "./i18n";
import { sanitizeCustom, THEMES, type CustomTheme, type ThemeId } from "./themes";

export type CursorStyle = "block" | "bar" | "underline";
export type BellStyle = "none" | "visual" | "sound";
export const INPUT_COLORS = ["magenta", "cyan", "green", "yellow", "blue", "red", "white"] as const;
export type InputColor = (typeof INPUT_COLORS)[number];
export const FONT_WEIGHTS = ["300", "normal", "500", "600", "bold"] as const;
export type FontWeight = (typeof FONT_WEIGHTS)[number];
export interface MetricsShown { cpu: boolean; gpu: boolean; ram: boolean; net: boolean }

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
  /** Subraya lo que escribes en el prompt. */
  underlineInput: boolean;
  inputColor: InputColor;
  /** Vista de chat: tus comandos a la derecha, las respuestas a la izquierda. */
  chatView: boolean;
  /** Activa solo el venv de Python y la versión de Node (.nvmrc) al entrar a un proyecto. */
  autoEnv: boolean;
  /** Formatear con el formateador del proyecto al guardar en el editor. */
  formatOnSave: boolean;
  /** Sugerencias y errores del editor (Python, JS y TS). */
  suggestions: boolean;
  language: Lang;
  customThemes: CustomTheme[];
  /** Opacidad del fondo (solo macOS), 0.5–1. */
  opacity: number;
  /** Desenfoque detrás de la ventana cuando es translúcida (solo macOS). */
  blur: boolean;
  paddingX: number;
  paddingY: number;
  fontWeight: FontWeight;
  fontWeightBold: FontWeight;
  letterSpacing: number;
  boldIsBright: boolean;
  /** Contraste mínimo entre texto y fondo (1 = sin ajustar). */
  minimumContrast: number;
  bell: BellStyle;
  copyOnSelect: boolean;
  /** Shell propio (ruta o nombre); vacío = el del sistema. */
  shell: string;
  metrics: MetricsShown;
  /** Rendimiento: "auto" ahorra cuando el equipo usa la batería o va muy cargado. */
  perfMode: PerfMode;
  /** Manifiesto JSON (https) donde buscar versiones nuevas; vacío = no buscar. */
  updateUrl: string;
  /** Instalar sola la versión nueva al abrir la app. */
  autoUpdate: boolean;
}

export type PerfMode = "auto" | "normal" | "ahorro";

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
  underlineInput: true,
  inputColor: "magenta",
  chatView: false,
  autoEnv: true,
  formatOnSave: true,
  suggestions: true,
  language: detectLang(),
  customThemes: [],
  opacity: 1,
  blur: true,
  paddingX: 12,
  paddingY: 10,
  fontWeight: "normal",
  fontWeightBold: "bold",
  letterSpacing: 0,
  boldIsBright: true,
  minimumContrast: 1,
  bell: "visual",
  copyOnSelect: false,
  shell: "",
  metrics: { cpu: true, gpu: true, ram: true, net: true },
  perfMode: "auto",
  updateUrl: "",
  autoUpdate: true,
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
  if (Array.isArray(r.customThemes)) {
    const seen = new Set<string>();
    s.customThemes = r.customThemes.slice(0, 30).map(sanitizeCustom).filter((c): c is CustomTheme => !!c && !seen.has(c.id) && !!seen.add(c.id));
  }
  if (typeof r.theme === "string" && (r.theme in THEMES || s.customThemes.some((c) => c.id === r.theme))) s.theme = r.theme as ThemeId;
  if (typeof r.fontFamily === "string" && r.fontFamily.trim()) s.fontFamily = r.fontFamily.trim().slice(0, 80);
  if (typeof r.fontSize === "number" && Number.isFinite(r.fontSize)) s.fontSize = clamp(Math.round(r.fontSize), FONT_SIZE.min, FONT_SIZE.max);
  if (typeof r.lineHeight === "number" && Number.isFinite(r.lineHeight)) s.lineHeight = clamp(Math.round(r.lineHeight * 20) / 20, 1, 2);
  if (r.cursorStyle === "block" || r.cursorStyle === "bar" || r.cursorStyle === "underline") s.cursorStyle = r.cursorStyle;
  if (typeof r.cursorBlink === "boolean") s.cursorBlink = r.cursorBlink;
  if (typeof r.optionAsMeta === "boolean") s.optionAsMeta = r.optionAsMeta;
  if (typeof r.highlightInput === "boolean") s.highlightInput = r.highlightInput;
  if (typeof r.underlineInput === "boolean") s.underlineInput = r.underlineInput;
  if (INPUT_COLORS.includes(r.inputColor as InputColor)) s.inputColor = r.inputColor as InputColor;
  if (typeof r.chatView === "boolean") s.chatView = r.chatView;
  if (typeof r.autoEnv === "boolean") s.autoEnv = r.autoEnv;
  if (typeof r.formatOnSave === "boolean") s.formatOnSave = r.formatOnSave;
  if (typeof r.suggestions === "boolean") s.suggestions = r.suggestions;
  const num = (v: unknown, lo: number, hi: number, step: number, f: number) =>
    typeof v === "number" && Number.isFinite(v) ? clamp(Math.round(v / step) * step, lo, hi) : f;
  s.opacity = num(r.opacity, 0.5, 1, 0.05, s.opacity);
  if (typeof r.blur === "boolean") s.blur = r.blur;
  s.paddingX = num(r.paddingX, 0, 40, 1, s.paddingX);
  s.paddingY = num(r.paddingY, 0, 40, 1, s.paddingY);
  if (FONT_WEIGHTS.includes(r.fontWeight as FontWeight)) s.fontWeight = r.fontWeight as FontWeight;
  if (FONT_WEIGHTS.includes(r.fontWeightBold as FontWeight)) s.fontWeightBold = r.fontWeightBold as FontWeight;
  s.letterSpacing = num(r.letterSpacing, -2, 5, 0.5, s.letterSpacing);
  if (typeof r.boldIsBright === "boolean") s.boldIsBright = r.boldIsBright;
  s.minimumContrast = num(r.minimumContrast, 1, 7, 0.5, s.minimumContrast);
  if (r.bell === "none" || r.bell === "visual" || r.bell === "sound") s.bell = r.bell;
  if (typeof r.copyOnSelect === "boolean") s.copyOnSelect = r.copyOnSelect;
  if (typeof r.shell === "string") s.shell = r.shell.trim().slice(0, 200);
  if (r.metrics && typeof r.metrics === "object") {
    const m = r.metrics as Record<string, unknown>;
    s.metrics = { ...DEFAULT_SETTINGS.metrics };
    for (const k of ["cpu", "gpu", "ram", "net"] as const) if (typeof m[k] === "boolean") s.metrics[k] = m[k] as boolean;
  }
  if (r.perfMode === "auto" || r.perfMode === "normal" || r.perfMode === "ahorro") s.perfMode = r.perfMode;
  if (typeof r.updateUrl === "string" && (r.updateUrl === "" || /^https:\/\/\S+$/.test(r.updateUrl.trim()))) s.updateUrl = r.updateUrl.trim().slice(0, 300);
  if (typeof r.autoUpdate === "boolean") s.autoUpdate = r.autoUpdate;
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
