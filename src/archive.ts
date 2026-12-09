/**
 * Pestañas archivadas: se guardan con su nombre, divisiones, carpetas y lo
 * último que mostraba cada panel, para reabrirlas después sin perder el hilo.
 */
import { parseWorkspace, type SavedTab } from "./workspace";

export interface ArchivedTab {
  id: string;
  name: string;
  archivedAt: number;
  tab: SavedTab;
  /** Texto de cada panel (en orden de lectura), recortado. */
  transcripts: string[];
}

const KEY = "terminal-morph.archive.v1";
export const MAX_ARCHIVED = 50;
export const MAX_TRANSCRIPT = 60_000; // caracteres por panel

/** Deja solo el final del texto si es muy largo (lo más reciente es lo útil). */
export function trimTranscript(text: string, max = MAX_TRANSCRIPT): string {
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  const nl = cut.indexOf("\n");
  return nl >= 0 && nl < 200 ? cut.slice(nl + 1) : cut;
}

export function parseArchive(raw: string | null): ArchivedTab[] {
  try {
    const list = JSON.parse(raw ?? "[]");
    if (!Array.isArray(list)) return [];
    const out: ArchivedTab[] = [];
    for (const a of list.slice(0, MAX_ARCHIVED)) {
      if (!a || typeof a.id !== "string" || typeof a.name !== "string") continue;
      const ws = parseWorkspace(JSON.stringify({ active: 0, tabs: [a.tab] }));
      if (!ws) continue;
      out.push({
        id: a.id.slice(0, 40),
        name: a.name.slice(0, 60),
        archivedAt: Number(a.archivedAt) || 0,
        tab: ws.tabs[0],
        transcripts: Array.isArray(a.transcripts) ? a.transcripts.filter((x: unknown) => typeof x === "string").map((x: string) => trimTranscript(x)) : [],
      });
    }
    return out;
  } catch {
    return [];
  }
}

export class ArchiveStore {
  private items: ArchivedTab[];

  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | null = globalThis.localStorage ?? null) {
    this.items = parseArchive(this.storage?.getItem(KEY) ?? null);
  }

  list(): readonly ArchivedTab[] {
    return this.items;
  }

  add(item: ArchivedTab): void {
    item.transcripts = item.transcripts.map((x) => trimTranscript(x));
    this.items = [item, ...this.items].slice(0, MAX_ARCHIVED);
    this.save();
  }

  take(id: string): ArchivedTab | undefined {
    const item = this.items.find((x) => x.id === id);
    if (item) this.remove(id);
    return item;
  }

  remove(id: string): void {
    this.items = this.items.filter((x) => x.id !== id);
    this.save();
  }

  private save(): void {
    // Si no cabe (almacenamiento lleno), se van quitando las más viejas.
    for (let n = this.items.length; n >= 0; n--) {
      try {
        this.storage?.setItem(KEY, JSON.stringify(this.items.slice(0, n)));
        this.items = this.items.slice(0, n);
        return;
      } catch {
        /* sigue intentando con menos */
      }
    }
  }
}
