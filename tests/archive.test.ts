import { describe, expect, it } from "vitest";
import { ArchiveStore, parseArchive, trimTranscript } from "../src/archive";

const tab = { root: { kind: "leaf" as const, cwd: "/tmp" }, focus: 0, name: "API" };

describe("pestañas archivadas", () => {
  it("guarda, lista (más reciente primero), reabre y borra", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = new ArchiveStore(storage);
    a.add({ id: "1", name: "uno", archivedAt: 1, tab, transcripts: ["hola"] });
    a.add({ id: "2", name: "dos", archivedAt: 2, tab, transcripts: [] });
    const b = new ArchiveStore(storage);
    expect(b.list().map((x) => x.id)).toEqual(["2", "1"]);
    expect(b.take("1")?.transcripts).toEqual(["hola"]);
    expect(new ArchiveStore(storage).list().map((x) => x.id)).toEqual(["2"]);
  });

  it("descarta entradas rotas y recorta textos largos", () => {
    expect(parseArchive('[{"id":"x","name":"n","tab":{"root":{"kind":"raro"}}}, 5, null]')).toEqual([]);
    expect(parseArchive("no es json")).toEqual([]);
    const long = Array.from({ length: 100 }, (_, i) => `línea ${i}`).join("\n");
    const cut = trimTranscript(long, 50);
    expect(cut.length).toBeLessThanOrEqual(50);
    expect(cut.endsWith("línea 99")).toBe(true);
    expect(cut.startsWith("línea")).toBe(true);
  });
});
