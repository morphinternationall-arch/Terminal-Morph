/** Puntos de pausa de todos los archivos. Se guardan entre sesiones. */
import { pathKey, type Value } from "./debug";

const KEY = "morph.breakpoints";

type Store = Pick<Storage, "getItem" | "setItem">;

export class Breakpoints {
  /** Por ruta comparable: la ruta como la usa el editor y sus líneas (desde 1). */
  private files = new Map<string, { path: string; lines: number[] }>();
  private subs = new Set<(path: string, lines: number[]) => void>();

  constructor(private storage: Store | null = globalThis.localStorage ?? null) {
    try {
      const saved: unknown = JSON.parse(this.storage?.getItem(KEY) ?? "{}");
      for (const [path, lines] of Object.entries(saved ?? {})) {
        const ok = Array.isArray(lines) ? lines.filter((n) => Number.isInteger(n) && n > 0) : [];
        if (ok.length) this.files.set(pathKey(path), { path, lines: ok });
      }
    } catch {
      /* guardado dañado: se empieza sin puntos */
    }
  }

  lines(path: string): readonly number[] {
    return this.files.get(pathKey(path))?.lines ?? [];
  }

  all(): { path: string; lines: number[] }[] {
    return [...this.files.values()];
  }

  set(path: string, lines: number[]): void {
    const next = [...new Set(lines)].sort((a, b) => a - b);
    if (next.join() === this.lines(path).join()) return;
    if (next.length) this.files.set(pathKey(path), { path, lines: next });
    else this.files.delete(pathKey(path));
    this.storage?.setItem(KEY, JSON.stringify(Object.fromEntries(this.all().map((f) => [f.path, f.lines]))));
    this.subs.forEach((f) => f(path, next));
  }

  subscribe(fn: (path: string, lines: number[]) => void): void {
    this.subs.add(fn);
  }
}

export const breakpoints = new Breakpoints();

/** Quién contesta los valores al pasar el ratón: el panel del depurador, con un programa en pausa. */
export const inspector: { peek: ((path: string, expr: string) => Promise<Value | null>) | null } = { peek: null };
