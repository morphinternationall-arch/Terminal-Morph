/** Distribuye commits en carriles para dibujar la gráfica de Git. */

export interface GraphCommit { hash: string; parents: string[] }

export interface GraphRow {
  /** Carril del commit. */
  col: number;
  /** Líneas de la mitad de arriba: [carril arriba, carril en el centro]. */
  top: [number, number][];
  /** Líneas de la mitad de abajo: [carril en el centro, carril abajo]. */
  bottom: [number, number][];
  /** Carriles ocupados en esta fila (para el ancho del dibujo). */
  width: number;
}

export function layoutGraph(commits: GraphCommit[]): GraphRow[] {
  let lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  for (const c of commits) {
    let col = lanes.indexOf(c.hash);
    const expected = col >= 0;
    if (col < 0) {
      col = lanes.indexOf(null);
      if (col < 0) col = lanes.length;
      lanes[col] = c.hash;
    }
    const before = lanes.slice();
    const top: [number, number][] = [];
    before.forEach((h, i) => {
      if (h === null || (!expected && i === col)) return;
      top.push([i, h === c.hash ? col : i]);
    });
    // Las ramas que llegaban a este commit terminan aquí.
    lanes = lanes.map((h) => (h === c.hash ? null : h));
    const parentCols: number[] = [];
    c.parents.forEach((p, k) => {
      let j = lanes.indexOf(p);
      if (j < 0) {
        j = k === 0 ? col : lanes.indexOf(null);
        if (j < 0) j = lanes.length;
        lanes[j] = p;
      }
      parentCols.push(j);
    });
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    const bottom: [number, number][] = [];
    lanes.forEach((h, j) => {
      if (h === null) return;
      if (!parentCols.includes(j) || before[j] === h) bottom.push([j, j]);
    });
    parentCols.forEach((j) => bottom.push([col, j]));
    const width = Math.max(before.length, lanes.length, col + 1);
    rows.push({ col, top, bottom, width });
  }
  return rows;
}
