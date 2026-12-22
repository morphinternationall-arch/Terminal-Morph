"use strict";
// Depurador de Node de Terminal Morph. Se carga con NODE_OPTIONS=--require en
// todos los procesos de Node que arranca el comando (npx, tsx…), pero solo
// actúa en el que corre el archivo que se quiere depurar: abre el inspector
// que Node ya trae, deja su dirección en un archivo y espera a la app.
(() => {
  const target = process.env.MORPH_DBG_TARGET;
  const out = process.env.MORPH_DBG_FILE;
  if (!target || !out || !process.argv[1]) return;
  if (!require("node:worker_threads").isMainThread) return;
  const fs = require("node:fs");
  const real = (p) => {
    try {
      p = fs.realpathSync.native(p);
    } catch {
      /* no existe: se compara tal cual */
    }
    return process.platform === "win32" ? p.toLowerCase() : p;
  };
  if (real(process.argv[1]) !== real(target) || fs.existsSync(out)) return;
  const inspector = require("node:inspector");
  inspector.open(0, "127.0.0.1", false);
  fs.writeFileSync(out, inspector.url() + "\n", { flag: "wx", mode: 0o600 });
  inspector.waitForDebugger();

  // Node avisa antes de correr un módulo ES, pero no uno de CommonJS. Aquí se
  // hace a mano con el archivo principal y los que vienen de TS: la app pone
  // sus puntos de pausa durante el `debugger` y sigue sola.
  const Module = require("node:module");
  const compile = Module.prototype._compile;
  Module.prototype._compile = function __morph_compile(code, file, ...rest) {
    const found = typeof code === "string" && !/[\\/]node_modules[\\/]/.test(file) ? [...code.matchAll(/^\/\/[#@] sourceMappingURL=(\S+)\s*$/gm)].pop() : null;
    const sourceMap = found ? found[1] : "";
    if (sourceMap || real(file) === real(target)) debugger;
    return compile.call(this, code, file, ...rest);
  };
})();
