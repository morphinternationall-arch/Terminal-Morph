/** Lo del depurador dentro del editor: puntos de pausa, línea detenida y valores al pasar el ratón. */
import { type EditorState, type Extension, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, gutter, GutterMarker, hoverTooltip, keymap } from "@codemirror/view";
import { breakpoints, inspector } from "./breakpoints";

class Dot extends GutterMarker {
  elementClass = "cm-bp";
}
const dot = new Dot();

class Arrow extends GutterMarker {
  elementClass = "cm-stop-gutter";
}
const arrow = new Arrow();

const toggle = StateEffect.define<number>();
const setStopped = StateEffect.define<number | null>();

const dots = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    set = set.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(toggle)) continue;
      let on = false;
      set.between(e.value, e.value, () => void (on = true));
      set = on ? set.update({ filter: (from) => from !== e.value }) : set.update({ add: [dot.range(e.value)] });
    }
    return set;
  },
});

const stopped = StateField.define<number | null>({
  create: () => null,
  update(pos, tr) {
    if (pos !== null) pos = tr.changes.mapPos(pos);
    for (const e of tr.effects) if (e.is(setStopped)) pos = e.value;
    return pos;
  },
  provide: (f) => EditorView.decorations.from(f, (pos) => (view) => (pos === null ? Decoration.none : Decoration.set(stopLine.range(view.state.doc.lineAt(pos).from)))),
});
const stopLine = Decoration.line({ class: "cm-stop" });

function linesOf(state: EditorState): number[] {
  const out: number[] = [];
  const it = state.field(dots).iter();
  for (; it.value; it.next()) out.push(state.doc.lineAt(it.from).number);
  return out;
}

/** Expresión bajo el ratón: en "caja.total.x", sobre "total", es "caja.total". */
export function expressionAt(line: string, col: number): { from: number; to: number; text: string } | null {
  const word = /[\p{L}\p{N}_$]/u;
  if (!word.test(line[col] ?? "")) return null;
  let to = col;
  while (to < line.length && word.test(line[to])) to++;
  let from = col;
  while (from > 0 && word.test(line[from - 1])) from--;
  while (from > 1 && line[from - 1] === "." && word.test(line[from - 2])) {
    from--;
    while (from > 0 && word.test(line[from - 1])) from--;
  }
  const text = line.slice(from, to);
  return /^\p{N}/u.test(text) || line[from - 1] === "." ? null : { from, to, text };
}

export function debugExtension(path: string): Extension {
  return [
    dots.init((state) => RangeSet.of(breakpoints.lines(path).filter((n) => n <= state.doc.lines).map((n) => dot.range(state.doc.line(n).from)))),
    stopped,
    gutter({
      class: "cm-bp-gutter",
      markers: (v) => v.state.field(dots),
      lineMarker: (v, block) => {
        const pos = v.state.field(stopped);
        return pos !== null && v.state.doc.lineAt(pos).from === block.from ? arrow : null;
      },
      lineMarkerChange: (u) => u.startState.field(stopped) !== u.state.field(stopped),
      initialSpacer: () => dot,
      domEventHandlers: {
        mousedown(view, block, e) {
          if ((e as MouseEvent).button !== 0) return false;
          view.dispatch({ effects: toggle.of(block.from) });
          return true;
        },
      },
    }),
    keymap.of([{ key: "F9", run: (v) => (v.dispatch({ effects: toggle.of(v.state.doc.lineAt(v.state.selection.main.head).from) }), true) }]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(toggle)))) breakpoints.set(path, linesOf(u.state));
    }),
    hoverTooltip(async (view, pos) => {
      if (!inspector.peek) return null;
      const line = view.state.doc.lineAt(pos);
      const ex = expressionAt(line.text, pos - line.from);
      const v = ex && (await inspector.peek(path, ex.text));
      if (!v) return null;
      return {
        pos: line.from + ex.from,
        end: line.from + ex.to,
        above: true,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-peek";
          const type = document.createElement("span");
          type.className = "dbg-type";
          type.textContent = v.type;
          dom.append(v.value, type);
          return { dom };
        },
      };
    }),
  ];
}

/** Marca la línea donde está detenido el programa (null: ninguna). */
export function markStopped(view: EditorView, line: number | null): void {
  if (view.state.field(stopped, false) === undefined) return;
  const doc = view.state.doc;
  view.dispatch({ effects: setStopped.of(line === null ? null : doc.line(Math.min(Math.max(1, line), doc.lines)).from) });
}
