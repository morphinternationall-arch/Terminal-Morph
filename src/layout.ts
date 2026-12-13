/**
 * Árbol de paneles divididos de una pestaña. Cada hoja es un panel y cada
 * nodo interno parte su espacio en dos, en fila (lado a lado) o columna.
 */
export type SplitDir = "row" | "column";

export type LayoutNode<P> =
  | { kind: "leaf"; pane: P }
  | { kind: "split"; dir: SplitDir; ratio: number; a: LayoutNode<P>; b: LayoutNode<P> };

export const leaf = <P>(pane: P): LayoutNode<P> => ({ kind: "leaf", pane });

export function leaves<P>(node: LayoutNode<P>): P[] {
  return node.kind === "leaf" ? [node.pane] : [...leaves(node.a), ...leaves(node.b)];
}

/** Divide el panel `target` y pone `added` a su derecha (row) o debajo (column). */
export function splitPane<P>(node: LayoutNode<P>, target: P, added: P, dir: SplitDir): LayoutNode<P> {
  if (node.kind === "leaf") {
    return node.pane === target ? { kind: "split", dir, ratio: 0.5, a: node, b: leaf(added) } : node;
  }
  return { ...node, a: splitPane(node.a, target, added, dir), b: splitPane(node.b, target, added, dir) };
}

/** Máximo de paneles por pestaña. */
export const MAX_PANES = 6;
/** Tamaño mínimo (px) que debe quedarle a cada mitad al dividir. */
export const MIN_PANE = { width: 240, height: 110 };

/** ¿Se puede dividir? null si sí; si no, el motivo ("max" o "small"). */
export function splitBlocked(panes: number, size: { width: number; height: number }, dir: SplitDir): "max" | "small" | null {
  if (panes >= MAX_PANES) return "max";
  const half = dir === "row" ? size.width / 2 : size.height / 2;
  return half < (dir === "row" ? MIN_PANE.width : MIN_PANE.height) ? "small" : null;
}

/** Quita un panel; su hermano ocupa el espacio. Devuelve null si era el último. */
export function removePane<P>(node: LayoutNode<P>, target: P): LayoutNode<P> | null {
  if (node.kind === "leaf") return node.pane === target ? null : node;
  const a = removePane(node.a, target);
  const b = removePane(node.b, target);
  if (!a) return b;
  if (!b) return a;
  return a === node.a && b === node.b ? node : { ...node, a, b };
}

export interface Rect { left: number; top: number; right: number; bottom: number }
export type Direction = "left" | "right" | "up" | "down";

/**
 * Elige el panel vecino en una dirección: el más cercano cuyo borde queda
 * del lado pedido y que se solapa en el otro eje con el panel actual.
 */
export function neighbor<P>(current: Rect, candidates: { pane: P; rect: Rect }[], dir: Direction): P | null {
  let best: P | null = null;
  let bestDist = Infinity;
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 0;
  for (const { pane, rect: r } of candidates) {
    let dist: number;
    let ok: boolean;
    switch (dir) {
      case "left": dist = current.left - r.right; ok = dist >= -1 && overlap(current.top, current.bottom, r.top, r.bottom); break;
      case "right": dist = r.left - current.right; ok = dist >= -1 && overlap(current.top, current.bottom, r.top, r.bottom); break;
      case "up": dist = current.top - r.bottom; ok = dist >= -1 && overlap(current.left, current.right, r.left, r.right); break;
      case "down": dist = r.top - current.bottom; ok = dist >= -1 && overlap(current.left, current.right, r.left, r.right); break;
    }
    if (ok && dist < bestDist) {
      best = pane;
      bestDist = dist;
    }
  }
  return best;
}
