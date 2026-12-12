/** Snippets: comandos guardados, con campos {{así}} que se piden al usarlos. */
export interface Snippet { id: string; name: string; command: string }

const KEY = "terminal-morph.snippets.v1";

const defaults = (): Snippet[] => [
  { id: "s1", name: "Logs de un contenedor", command: "docker logs -f --tail 200 {{contenedor}}" },
  { id: "s2", name: "Rama nueva para un ticket", command: "git checkout -b fix/{{ticket}}" },
  { id: "s3", name: "¿Quién usa este puerto?", command: "lsof -nP -iTCP:{{puerto:3000}} -sTCP:LISTEN" },
];

export function parseSnippets(raw: string | null): Snippet[] | null {
  try {
    const v = JSON.parse(raw ?? "null");
    if (!Array.isArray(v)) return null;
    return v
      .filter((s) => s && typeof s.name === "string" && typeof s.command === "string" && s.name.trim() && s.command.trim())
      .slice(0, 200)
      .map((s) => ({ id: typeof s.id === "string" ? s.id : Math.random().toString(36).slice(2, 10), name: s.name.trim().slice(0, 80), command: s.command }));
  } catch {
    return null;
  }
}

export const snippetStore = {
  list: (): Snippet[] => parseSnippets(localStorage.getItem(KEY)) ?? defaults(),
  save: (all: Snippet[]) => localStorage.setItem(KEY, JSON.stringify(all)),
};
