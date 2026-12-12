/** Estado de las sesiones de IA, sus puertos y el contexto (@git-diff…) de las instrucciones. */
import type { Listener } from "./tools";

/** Estados de una sesión (las claves en español se traducen con t()). */
export type SessionStatus = "trabajando" | "esperando aprobación" | "con error" | "cambios listos" | "en espera" | "cerrada";

/**
 * Preguntas de permiso de los agentes (Claude Code, Codex, aider…) y de
 * cualquier programa que espere un sí o un no.
 */
const APPROVAL = [
  /do you want to (proceed|make this edit|create|run|allow|apply)/i,
  /\b(allow|approve|permit)\b.*\?\s*$/im,
  /❯\s*1\.\s*yes/i,
  /\byes, and don'?t ask again\b/i,
  /\[y\/n\]|\(y\/n\)|\[y\/N\]|\[Y\/n\]|\(yes\/no\)/,
  /press enter to (continue|confirm)/i,
  /¿(quieres|deseas|permites)\b/i,
];

/** ¿El final de la pantalla es una pregunta de permiso? */
export const isAwaitingApproval = (tail: string) => APPROVAL.some((r) => r.test(tail));

/** Errores que un agente muestra sin salir (la API falló, se acabó el saldo…). */
const AGENT_ERROR = /\bAPI Error\b|\b(rate limit|overloaded_error|insufficient_quota|authentication_error)\b|^\s*error: /im;

export interface StateInput {
  /** ¿Tiene una pestaña abierta? */
  open: boolean;
  /** ¿Imprimió algo hace muy poco? */
  busy: boolean;
  /** Últimas líneas de la pantalla. */
  tail: string;
  /** Código del último comando que terminó en esa pestaña (null si sigue o no se sabe). */
  lastExit: number | null;
  /** Archivos cambiados en su carpeta (undefined si aún no se sabe). */
  changes?: number;
}

export function detectStatus(s: StateInput): SessionStatus {
  if (!s.open) return "cerrada";
  if (s.busy) return "trabajando";
  if (isAwaitingApproval(s.tail)) return "esperando aprobación";
  if ((s.lastExit !== null && s.lastExit !== 0 && s.lastExit !== 130) || AGENT_ERROR.test(s.tail)) return "con error";
  if (s.changes) return "cambios listos";
  return "en espera";
}

/** Normaliza una ruta para comparar (sin / final, con / en Windows). */
const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** ¿`path` está dentro de `dir` (o es la misma)? */
export function isInside(path: string, dir: string): boolean {
  const a = norm(path), b = norm(dir);
  return a === b || a.startsWith(b + "/");
}

/**
 * Puertos de una sesión: los procesos que salieron de los shells de sus
 * paneles, o que corren dentro de su copia aislada.
 */
export function sessionPorts(all: readonly Listener[], shellPids: readonly number[], worktree?: string): Listener[] {
  const pids = new Set(shellPids);
  const seen = new Set<number>();
  return all.filter((l) => {
    const mine = pids.has(l.pid) || l.ancestors.some((a) => pids.has(a)) || (!!worktree && !!l.cwd && isInside(l.cwd, worktree));
    if (!mine || seen.has(l.port)) return false;
    seen.add(l.port);
    return true;
  });
}

/** Variables de contexto que se pueden poner en una instrucción guardada. */
export const CONTEXT_TOKENS = ["git-diff", "git-status", "tree", "last-error"] as const;
export type ContextToken = (typeof CONTEXT_TOKENS)[number];

/** Tokens @… que aparecen en un texto (sin repetir). */
export function contextTokens(text: string): ContextToken[] {
  const found = new Set<ContextToken>();
  for (const m of text.matchAll(/(^|[\s(])@(git-diff|git-status|tree|last-error)\b/g)) found.add(m[2] as ContextToken);
  return [...found];
}

/**
 * Cambia cada @token por su contenido en un bloque de código. Lo que no se
 * pudo obtener queda como nota para que el agente sepa que falta.
 */
export async function expandContext(text: string, get: (k: ContextToken) => Promise<string>): Promise<string> {
  const tokens = contextTokens(text);
  if (!tokens.length) return text;
  const values = new Map<ContextToken, string>();
  await Promise.all(tokens.map(async (k) => values.set(k, await get(k).catch((e) => `(${String(e)})`))));
  return text.replace(/(^|[\s(])@(git-diff|git-status|tree|last-error)\b/g, (_m, pre: string, k: ContextToken) => {
    const v = values.get(k)?.trim() || "(vacío)";
    const lang = k === "git-diff" ? "diff" : "";
    return `${pre}\n\n<${k}>\n\`\`\`${lang}\n${v}\n\`\`\`\n</${k}>\n`;
  });
}
