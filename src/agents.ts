/** Espacio de IA: sesiones de agentes, copias aisladas y revisión de cambios. */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./backend";
import { t } from "./i18n";
import { userQuote } from "./tools";

export type AgentId = "claude" | "codex" | "otro";
export type PermMode = "ask" | "auto";

export const AGENT_NAMES: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex", otro: "Otro comando" };

export interface Worktree { path: string; branch: string; base: string; root: string }
export interface Change { path: string; status: string; added: number; removed: number; approved: boolean; /** Ya en un commit de la rama: solo falta integrarlo. */ saved?: boolean }

/** Archivos que todavía piden algo (revisar o guardar); los ya guardados en la rama no cuentan. */
export function pendingCount(changes: readonly Change[]): number {
  return changes.filter((c) => !c.saved).length;
}

export interface AgentSession {
  id: string;
  name: string;
  agent: AgentId;
  /** Solo para "otro": el comando a correr. */
  command?: string;
  /** Carpeta donde trabaja (la copia aislada si la hay). */
  cwd: string;
  perm: PermMode;
  worktree?: Worktree;
  created: number;
}

export interface SavedPrompt {
  id: string;
  title: string;
  /** Puede llevar @git-diff, @git-status, @tree o @last-error. */
  text: string;
  /** Si se da, la instrucción solo aparece en ese proyecto. */
  project?: string;
}

const quote = userQuote;

/**
 * Comando para arrancar (o retomar) el agente. «Preguntar» deja que el agente
 * pida permiso antes de editar o correr comandos; «Automático» lo deja editar
 * archivos de la carpeta sin preguntar.
 */
export function agentCommand(s: Pick<AgentSession, "agent" | "perm" | "command">, prompt = "", resume = false): string {
  const p = prompt.trim() ? " " + quote(prompt.trim()) : "";
  switch (s.agent) {
    case "claude":
      return `claude --permission-mode ${s.perm === "auto" ? "acceptEdits" : "default"}${resume ? " --continue" : ""}${p}`;
    case "codex": {
      const flags = `-a ${s.perm === "auto" ? "never" : "on-request"} -s workspace-write`;
      return resume ? `codex resume --last ${flags}` : `codex ${flags}${p}`;
    }
    default:
      return (s.command ?? "").trim();
  }
}

// ---------- Guardado local ----------

const SESSIONS_KEY = "terminal-morph.ai-sessions.v1";
const PROMPTS_KEY = "terminal-morph.ai-prompts.v1";

const defaultPrompts = (): SavedPrompt[] => [
  { id: "p1", title: t("Revisar los cambios"), text: t("Revisa los cambios sin commit de este repo: busca errores, casos que falten y cosas que se puedan simplificar. No edites nada todavía; dame la lista.") },
  { id: "p2", title: t("Escribir tests"), text: t("Escribe tests para el código que cambiamos en esta sesión, córrelos y arregla lo que falle.") },
  { id: "p3", title: t("Explicar este error"), text: t("Explícame la causa de este error y propón el arreglo más pequeño: @last-error") },
];

function load<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return Array.isArray(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

export const store = {
  sessions: (): AgentSession[] => load(SESSIONS_KEY, [] as AgentSession[]),
  saveSessions: (s: AgentSession[]) => localStorage.setItem(SESSIONS_KEY, JSON.stringify(s)),
  prompts: (): SavedPrompt[] => load(PROMPTS_KEY, defaultPrompts()),
  savePrompts: (p: SavedPrompt[]) => localStorage.setItem(PROMPTS_KEY, JSON.stringify(p)),
};

export const newId = () => Math.random().toString(36).slice(2, 10);

// ---------- Rust ----------

const demoChanges: Change[] = [
  { path: "src/retry.ts", status: "M", added: 2, removed: 1, approved: false },
  { path: "src/client.ts", status: "M", added: 1, removed: 1, approved: false },
  { path: "tests/retry.test.ts", status: "A", added: 12, removed: 0, approved: false },
];
const demoDiff = `diff --git a/src/retry.ts b/src/retry.ts
--- a/src/retry.ts
+++ b/src/retry.ts
@@ -1,6 +1,7 @@
 import { sleep } from "./sleep";
 
-const RETRIES = 10;
+/** Intentos máximos antes de rendirse. */
+export const MAX_RETRIES = 5;
 
 export async function retry<T>(fn: () => Promise<T>): Promise<T> {
`;

export const ai = {
  detect: (): Promise<{ id: string; path: string | null }[]> =>
    isTauri() ? invoke("agents_detect") : Promise.resolve([{ id: "claude", path: "/usr/local/bin/claude" }, { id: "codex", path: null }]),
  createWorktree: (dir: string, name: string): Promise<Worktree> =>
    isTauri()
      ? invoke("worktree_create", { dir, name })
      : Promise.resolve({ path: `/demo/.morph-worktrees/${name}`, branch: `morph/${name}`, base: "main", root: "/demo" }),
  changes: (dir: string, base?: string): Promise<Change[]> =>
    isTauri() ? invoke("session_changes", { dir, base: base ?? null }) : Promise.resolve(demoChanges),
  diff: (dir: string, base: string | undefined, file: string): Promise<string> =>
    isTauri() ? invoke("session_file_diff", { dir, base: base ?? null, file }) : Promise.resolve(demoDiff),
  approve: (dir: string, file: string): Promise<void> =>
    isTauri() ? invoke("change_approve", { dir, file }) : Promise.resolve(void demoChanges.forEach((c) => c.path === file && (c.approved = true))),
  reject: (dir: string, base: string | undefined, file: string): Promise<void> =>
    isTauri()
      ? invoke("change_reject", { dir, base: base ?? null, file })
      : Promise.resolve(void demoChanges.splice(demoChanges.findIndex((c) => c.path === file), 1)),
  commit: (dir: string, message: string): Promise<string> => (isTauri() ? invoke("worktree_commit", { dir, message }) : Promise.resolve("abc1234")),
  merge: (w: Worktree): Promise<void> => (isTauri() ? invoke("worktree_merge", { root: w.root, branch: w.branch, base: w.base }) : Promise.resolve()),
  removeWorktree: (w: Worktree): Promise<void> =>
    isTauri() ? invoke("worktree_remove", { root: w.root, path: w.path, branch: w.branch }) : Promise.resolve(),
};

/** Separa un diff unificado en líneas con su tipo, para pintarlo. */
export function parseDiff(diff: string): { kind: "add" | "del" | "hunk" | "ctx" | "meta"; text: string; oldNo?: number; newNo?: number }[] {
  const out: ReturnType<typeof parseDiff> = [];
  let o = 0, n = 0, inHunk = false;
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      o = Number(m[1]);
      n = Number(m[2]);
      inHunk = true;
      out.push({ kind: "hunk", text: line });
    } else if (!inHunk) {
      out.push({ kind: "meta", text: line });
    } else if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), newNo: n++ });
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldNo: o++ });
    } else if (line.startsWith("\\")) {
      out.push({ kind: "meta", text: line });
    } else {
      out.push({ kind: "ctx", text: line.slice(1), oldNo: o++, newNo: n++ });
    }
  }
  return out;
}
