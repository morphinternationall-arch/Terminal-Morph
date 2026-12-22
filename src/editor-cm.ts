/** Partes de CodeMirror que usa el editor (se cargan bajo demanda). */
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, foldGutter, indentOnInput, LanguageDescription, syntaxHighlighting, HighlightStyle } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { acceptCompletion, autocompletion } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";
import { debugKind } from "./debug";
import { debugExtension } from "./debug-cm";

export { markStopped } from "./debug-cm";
import { lspSlot } from "./lsp-cm";

export { clearServer, countProblems, lspSlot, nextProblem, Servers } from "./lsp-cm";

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
  ".cm-tooltip": { backgroundColor: "var(--chrome)", color: "var(--fg)", border: "1px solid var(--line)", borderRadius: "8px", boxShadow: "0 8px 24px rgba(0,0,0,.35)" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul": { fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: "12.5px", maxHeight: "16em" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li": { padding: "2px 8px" },
  ".cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--sel)", color: "var(--fg)" },
  ".cm-completionMatchedText": { textDecoration: "none", color: "var(--accent)", fontWeight: "600" },
  ".cm-completionDetail": { color: "var(--muted)", fontStyle: "normal" },
  ".cm-completionIcon": { color: "var(--muted)", opacity: "1" },
  ".cm-tooltip.cm-completionInfo": { padding: "6px 10px", maxWidth: "420px", maxHeight: "260px", overflow: "auto" },
  ".cm-lsp-documentation": { padding: "4px 8px", maxWidth: "560px", maxHeight: "280px", overflow: "auto", fontSize: "12.5px", lineHeight: "1.5" },
  ".cm-completionInfo .cm-lsp-documentation": { padding: "0" },
  ".cm-lsp-documentation pre, .cm-lsp-documentation code, .cm-lsp-detail": { fontFamily: '"JetBrains Mono", ui-monospace, monospace', whiteSpace: "pre-wrap" },
  ".cm-diagnostic": { padding: "5px 10px", whiteSpace: "pre-wrap", maxWidth: "560px" },
  ".cm-diagnostic-error": { borderLeftColor: "var(--bad, #ff7a85)" },
  ".cm-diagnostic-warning": { borderLeftColor: "var(--warn, #f5c26b)" },
  ".cm-diagnosticSource": { color: "var(--muted)", opacity: "1" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--bad, #ff7a85) 1px", textUnderlineOffset: "3px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--warn, #f5c26b) 1px", textUnderlineOffset: "3px" },
  ".cm-lintRange-info, .cm-lintRange-hint": { backgroundImage: "none" },
  ".cm-unused": { opacity: ".55" },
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
      autocompletion(),
      keymap.of([{ key: "Tab", run: acceptCompletion }, ...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      theme,
      EditorView.updateListener.of((u) => u.docChanged && onChange()),
      ...(lang ? [lang] : []),
      lspSlot.of([]),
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
