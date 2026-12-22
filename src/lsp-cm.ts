/** Conexión entre CodeMirror y los servidores de lenguaje (se carga con el editor). */
import { autocompletion, insertCompletionText, pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { forEachDiagnostic, nextDiagnostic, previousDiagnostic, setDiagnostics, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import { hoverTooltips, jumpToDefinitionKeymap, LSPClient, LSPPlugin, signatureHelp } from "@codemirror/lsp-client";
import { Compartment, type EditorState, type Extension, type StateEffect, type Text, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { dev } from "./devtools";
import { editRange, insertedText, languageOf, lsp, pathToUri, severityOf, shortMessage, uriToPath, workRoot, type CompletionItem, type CompletionList, type LspDiagnostic, type Position, type ServerKind } from "./lsp";
import { tools } from "./tools";

/** Lugar de las extensiones del servidor en cada archivo: vacío hasta que conecta. */
export const lspSlot = new Compartment();

const KINDS = ["", "text", "method", "function", "class", "property", "variable", "class", "interface", "namespace", "property", "keyword", "constant", "enum", "keyword", "text", "constant", "text", "text", "text", "constant", "constant", "class", "property", "keyword", "type"];

/** Posición del protocolo → posición en el texto (sin salirse de él). */
function offset(doc: Text, p: Position): number {
  if (p.line >= doc.lines) return doc.length;
  const line = doc.line(p.line + 1);
  return Math.min(line.from + p.character, line.to);
}

const SAFE_TAGS = new Set("P BR PRE CODE STRONG EM B I UL OL LI H1 H2 H3 H4 H5 H6 HR BLOCKQUOTE TABLE THEAD TBODY TR TH TD SPAN DIV DEL".split(" "));

/** Deja solo formato en la documentación: viene de comentarios de cualquier paquete. */
export function cleanHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const el of [...doc.body.querySelectorAll("*")]) {
    if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "TEMPLATE", "SVG", "MATH"].includes(el.tagName.toUpperCase())) el.remove();
    else if (!SAFE_TAGS.has(el.tagName)) el.replaceWith(...el.childNodes);
    else for (const a of [...el.attributes]) if (a.name !== "class") el.removeAttribute(a.name);
  }
  return doc.body.innerHTML;
}

function docNode(plugin: LSPPlugin, item: CompletionItem): Node | null {
  if (!item.detail && !item.documentation) return null;
  const el = document.createElement("div");
  el.className = "cm-lsp-documentation";
  if (item.detail) {
    const d = document.createElement("div");
    d.className = "cm-lsp-detail";
    d.textContent = item.detail;
    el.append(d);
  }
  if (item.documentation) {
    const d = document.createElement("div");
    d.innerHTML = plugin.docToHTML(item.documentation);
    el.append(d);
  }
  return el;
}

function toCompletion(plugin: LSPPlugin, item: CompletionItem, list: CompletionList, doc: Text): Completion {
  const canResolve = !!plugin.client.serverCapabilities?.completionProvider?.resolveProvider;
  let resolved: Promise<CompletionItem> | null = null;
  // Documentación e imports automáticos: algunos servidores los mandan aparte, al pedirlos.
  const resolve = () => (resolved ??= canResolve ? plugin.client.request<CompletionItem, CompletionItem>("completionItem/resolve", item).then((r) => r ?? item, () => item) : Promise.resolve(item));
  const range = editRange(item, list);
  const text = insertedText(item);
  const from0 = item.labelDetails?.description;
  return {
    label: item.label,
    type: KINDS[item.kind ?? 0] || undefined,
    detail: from0 ?? item.labelDetails?.detail,
    sortText: item.sortText,
    boost: from0 ? -10 : 0,
    info: async () => docNode(plugin, await resolve()),
    apply: (view, completion, from, to) => {
      const start = range ? Math.min(offset(doc, range.start), from) : from;
      const pending = item.additionalTextEdits ? Promise.resolve(item) : resolve();
      view.dispatch({ ...insertCompletionText(view.state, text, start, to), annotations: pickedCompletion.of(completion) });
      // El import se agrega después, arriba de lo escrito. Si esa parte cambió, se omite.
      void pending.then((r) => {
        const edits = (r.additionalTextEdits ?? []).map((e) => ({ from: offset(doc, e.range.start), to: offset(doc, e.range.end), insert: e.newText }));
        const end = Math.max(0, ...edits.map((e) => e.to));
        const now = view.state.doc;
        if (!edits.length || end > start || LSPPlugin.get(view) !== plugin || now.sliceString(0, end) !== doc.sliceString(0, end)) return;
        view.dispatch({ changes: edits, userEvent: "input.complete" });
      });
    },
  };
}

async function completions(cx: CompletionContext): Promise<CompletionResult | null> {
  const plugin = cx.view && LSPPlugin.get(cx.view);
  if (!plugin) return null;
  const word = cx.matchBefore(/[\p{L}\p{N}_$]+/u);
  const before = cx.state.sliceDoc(cx.pos - 1, cx.pos);
  const triggers = plugin.client.serverCapabilities?.completionProvider?.triggerCharacters ?? [];
  // El espacio es disparador en TypeScript, pero abrir la lista en cada espacio estorba.
  const triggered = !word && before !== " " && triggers.includes(before);
  if (!cx.explicit && !triggered && (!word || /^\d/.test(word.text))) return null;
  plugin.client.sync();
  const params = {
    textDocument: { uri: plugin.uri },
    position: plugin.toPosition(cx.pos),
    context: triggered ? { triggerKind: 2, triggerCharacter: before } : { triggerKind: 1 },
  };
  cx.addEventListener("abort", () => plugin.client.cancelRequest(params));
  const doc = cx.state.doc;
  const res = await plugin.client.request<typeof params, CompletionList | CompletionItem[] | null>("textDocument/completion", params).catch(() => null);
  if (!res || cx.aborted) return null;
  const list = Array.isArray(res) ? { items: res } : res;
  if (!list.items.length) return null;
  return {
    from: word?.from ?? cx.pos,
    options: list.items.map((i) => toCompletion(plugin, i, list, doc)),
    validFor: list.isIncomplete ? undefined : /^[\p{L}\p{N}_$]*$/u,
  };
}

/** Pide los errores del archivo al abrirlo y cuando se deja de escribir. */
const diagnostics = ViewPlugin.fromClass(
  class {
    private timer = 0;
    private alive = true;
    constructor(private view: EditorView) {
      this.schedule(0);
    }
    update(u: ViewUpdate) {
      if (u.docChanged) this.schedule(350);
    }
    schedule(ms: number) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.pull(), ms);
    }
    private async pull() {
      const plugin = LSPPlugin.get(this.view);
      if (!plugin) return;
      plugin.client.sync();
      const doc = this.view.state.doc;
      type Report = { items?: LspDiagnostic[] } | null;
      const r = await plugin.client.request<unknown, Report>("textDocument/diagnostic", { textDocument: { uri: plugin.uri } }).catch(() => null);
      // Si se siguió escribiendo, ya hay otra petición en camino.
      if (!r?.items || !this.alive || this.view.state.doc !== doc) return;
      const list = r.items.map((d): Diagnostic => {
        const from = offset(doc, d.range.start);
        const unused = d.tags?.includes(1);
        return { from, to: Math.max(from, offset(doc, d.range.end)), severity: severityOf(d), message: shortMessage(d.message), source: d.source, markClass: unused ? "cm-unused" : undefined };
      });
      this.view.dispatch(setDiagnostics(this.view.state, list));
    }
    destroy() {
      this.alive = false;
      clearTimeout(this.timer);
    }
  },
);

/** Errores y avisos marcados ahora. */
export function countProblems(view: EditorView): { errors: number; warnings: number } {
  const n = { errors: 0, warnings: 0 };
  forEachDiagnostic(view.state, (d) => {
    if (d.severity === "error") n.errors++;
    else if (d.severity === "warning") n.warnings++;
  });
  return n;
}

/** Quita las sugerencias y las marcas de error de un archivo. */
export const clearServer = (state: EditorState): TransactionSpec => ({ effects: [lspSlot.reconfigure([]), ...(setDiagnostics(state, []).effects as StateEffect<unknown>[])] });

export const nextProblem = (view: EditorView): boolean => nextDiagnostic(view);

interface Server {
  key: string;
  id: number;
  root: string;
  client: LSPClient;
  paths: Set<string>;
  /** Lo cerramos nosotros o ya se atendió su salida. */
  stopped: boolean;
}

export interface ServersHost {
  /** Abre un archivo en el editor (ir a la definición) y devuelve su vista. */
  open(path: string): Promise<EditorView | null>;
  onProblems(): void;
  /** El servidor de estos archivos terminó de golpe. */
  onExit(): void;
}

/** Los servidores en marcha: uno por lenguaje y proyecto, mientras tenga archivos abiertos. */
export class Servers {
  private running = new Map<string, Promise<Server>>();
  /** De qué servidor es cada archivo abierto. */
  private byPath = new Map<string, Promise<Server>>();
  private crashes = new Map<string, number>();

  constructor(private host: ServersHost) {}

  /** Extensiones para un archivo, o null si su lenguaje no tiene sugerencias. */
  async extension(path: string): Promise<Extension | null> {
    const lang = languageOf(path);
    if (!lang) return null;
    let s = this.byPath.get(path);
    if (!s) {
      s = this.serverFor(lang.kind, path);
      this.byPath.set(path, s);
      s.catch(() => this.byPath.get(path) === s && this.byPath.delete(path));
    }
    const server = await s;
    if (this.byPath.get(path) !== s) return null; // se cerró mientras arrancaba
    server.paths.add(path);
    return server.client.plugin(pathToUri(path), lang.id);
  }

  private async serverFor(kind: ServerKind, path: string): Promise<Server> {
    const dir = path.replace(/[\\/][^\\/]*$/, "") || "/";
    const [project, home] = await Promise.all([dev.projectScan(dir), tools.homeDir()]);
    const root = workRoot(dir, project?.root ?? null, home);
    const key = `${kind}|${root ?? ""}`;
    let s = this.running.get(key);
    if (!s) {
      if ((this.crashes.get(key) ?? 0) >= 3) throw new Error("el servidor se cerró varias veces");
      s = this.start(kind, root, key);
      this.running.set(key, s);
      s.catch(() => this.running.delete(key));
    }
    return s;
  }

  private async start(kind: ServerKind, root: string | null, key: string): Promise<Server> {
    const handlers = new Set<(msg: string) => void>();
    let server: Server | null = null;
    let ended = false;
    const { id, root: dir } = await lsp.start(kind, root, (msg) => {
      if (!msg) {
        ended = true;
        if (server) this.exited(server);
        return;
      }
      const m = JSON.parse(msg) as { id?: unknown; method?: string };
      // Avisos de registro del servidor: basta con aceptarlos.
      if (m.method && m.id !== undefined && /^client\/(un)?registerCapability$/.test(m.method)) {
        lsp.send(id, JSON.stringify({ jsonrpc: "2.0", id: m.id, result: null }));
        return;
      }
      for (const h of handlers) h(msg);
    });
    if (ended) throw new Error("el servidor no arrancó");
    const client = new LSPClient({
      rootUri: pathToUri(dir),
      timeout: 20000,
      sanitizeHTML: cleanHtml,
      extensions: [
        { clientCapabilities: { textDocument: { completion: { completionItem: { snippetSupport: false, labelDetailsSupport: true, resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] } } }, diagnostic: {}, publishDiagnostics: { tagSupport: { valueSet: [1, 2] } } } } },
        autocompletion({ override: [completions] }),
        hoverTooltips({ hoverTime: 400 }),
        signatureHelp(),
        diagnostics,
        keymap.of([...jumpToDefinitionKeymap, { key: "F8", run: nextDiagnostic, shift: previousDiagnostic }]),
        EditorView.updateListener.of((u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(setDiagnosticsEffect))) && this.host.onProblems()),
      ],
    });
    client.workspace.displayFile = async (uri) => {
      const path = uriToPath(uri);
      if (!path) return null;
      // La definición se consulta en el mismo servidor, aunque esté en otra carpeta (un paquete instalado).
      const own = this.running.get(key);
      if (own && !this.byPath.has(path)) this.byPath.set(path, own);
      return this.host.open(path);
    };
    server = { key, id, root: dir, client, paths: new Set(), stopped: false };
    client.connect({ send: (m) => lsp.send(id, m), subscribe: (h) => void handlers.add(h), unsubscribe: (h) => void handlers.delete(h) });
    return server;
  }

  private exited(s: Server): void {
    if (s.stopped) return;
    this.crashes.set(s.key, (this.crashes.get(s.key) ?? 0) + 1);
    this.drop(s);
    this.host.onExit();
  }

  private drop(s: Server): void {
    if (s.stopped) return;
    s.stopped = true;
    this.running.delete(s.key);
    for (const p of s.paths) this.byPath.delete(p);
    s.client.disconnect();
    lsp.stop(s.id);
  }

  /** Se cerró un archivo: su servidor termina si ya no tiene ninguno. */
  closed(path: string): void {
    const p = this.byPath.get(path);
    this.byPath.delete(path);
    void p?.then((s) => {
      s.paths.delete(path);
      if (!s.paths.size && ![...this.byPath.values()].includes(p)) this.drop(s);
    }, () => {});
  }

  /** Termina todos (al apagar las sugerencias). */
  stopAll(): void {
    this.byPath.clear();
    this.crashes.clear();
    for (const p of [...this.running.values()]) void p.then((s) => this.drop(s), () => {});
  }

  /**
   * Avisa que el proyecto pudo cambiar por fuera (git, npm install, otro
   * editor…): el servidor vuelve a mirar la carpeta y se piden los errores.
   */
  refresh(view: EditorView | null, saved?: string): void {
    for (const p of this.running.values()) {
      void p.then((s) => {
        const changes = saved ? [{ uri: pathToUri(saved), type: 2 }] : [{ uri: pathToUri(s.root), type: 1 }];
        if (saved && s.paths.has(saved)) s.client.notification("textDocument/didSave", { textDocument: { uri: pathToUri(saved) } });
        s.client.notification("workspace/didChangeWatchedFiles", { changes });
        if (view && LSPPlugin.get(view)?.client === s.client) view.plugin(diagnostics)?.schedule(100);
      }, () => {});
    }
  }
}
