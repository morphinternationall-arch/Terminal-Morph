/** Partes de CodeMirror que usa el editor (se cargan bajo demanda). */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, foldGutter, indentOnInput, LanguageDescription, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";
import { debugKind } from "./debug";
import { debugExtension } from "./debug-cm";

export { markStopped } from "./debug-cm";

/** Colores tomados de las variables del tema activo, así cambian con él. */
const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--fg)", backgroundColor: "var(--bg)", fontSize: "13px" },
  ".cm-scroller": { fontFamily: '"JetBrains Mono", ui-monospace, monospace', lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--accent)" },
  ".cm-cursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--sel) !important" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--muted)", border: "none" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--sel) 45%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg)" },
  ".cm-matchingBracket": { outline: "1px solid var(--accent)", backgroundColor: "transparent" },
  ".cm-panels": { backgroundColor: "var(--chrome)", color: "var(--fg)" },
});

const colors = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--accent)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--hl-str, #6fe3a2)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--hl-num, #f5c26b)" },
  { tag: [t.comment, t.meta], color: "var(--muted)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--hl-fn, #7cc4ff)" },
  { tag: [t.typeName, t.className, t.tagName], color: "var(--hl-type, #ff9ecd)" },
  { tag: [t.heading], color: "var(--accent)", fontWeight: "600" },
  { tag: [t.link, t.url], color: "var(--hl-fn, #7cc4ff)", textDecoration: "underline" },
]);

export async function createState(text: string, path: string, onChange: () => void): Promise<EditorState> {
  const desc = LanguageDescription.matchFilename(languages, path.split(/[\\/]/).pop() ?? path);
  const lang = desc ? await desc.load().catch(() => null) : null;
  return EditorState.create({
    doc: text,
    extensions: [
      ...(debugKind(path, null) ? [debugExtension(path)] : []),
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      syntaxHighlighting(colors),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      theme,
      EditorView.updateListener.of((u) => u.docChanged && onChange()),
      ...(lang ? [lang] : []),
    ],
  });
}

export function createView(state: EditorState, parent: HTMLElement): EditorView {
  return new EditorView({ state, parent });
}

/** Lleva el cursor a una línea (y columna), centrada en pantalla. */
export function gotoLine(view: EditorView, line: number, col = 1): void {
  const doc = view.state.doc;
  const l = doc.line(Math.min(Math.max(1, line), doc.lines));
  const pos = Math.min(l.from + Math.max(0, col - 1), l.to);
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
}
