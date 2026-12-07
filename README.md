# Terminal Morph

Terminal personalizable para macOS: pestañas, paneles divididos, temas y fuentes a tu gusto. Hecha con [Tauri 2](https://tauri.app) (Rust) y [xterm.js](https://xtermjs.org), así que abre rápido y usa poca memoria.

## Qué tiene hoy (paso 2)

- Shell real por panel (zsh o tu `$SHELL`, como shell de login para que cargue tu PATH).
- Pestañas y paneles divididos a la derecha o abajo, con divisores que se arrastran (doble clic los centra).
- 4 temas: Morph Noche, Morph Día, Bosque y Tinta.
- Ajustes de fuente, tamaño, interlineado, cursor, historial y Option como Meta. Se guardan solos.
- Enlaces clicables y render por GPU (WebGL).

## Atajos

| Atajo | Acción |
|---|---|
| ⌘T | Nueva pestaña |
| ⌘D | Dividir a la derecha |
| ⌘⇧D | Dividir abajo |
| ⌘W | Cerrar panel (y la pestaña si era el último) |
| ⌘1 … ⌘9 | Ir a la pestaña |
| ⌘⇧[ y ⌘⇧], o Ctrl+Tab | Pestaña anterior / siguiente |
| ⌘⌥ + flechas | Moverse entre paneles |
| ⌘+ / ⌘− / ⌘0 | Tamaño de letra |
| ⌘K | Limpiar la terminal |
| ⌘, | Ajustes |

## Instalar en tu Mac

### Opción A: descargar la app compilada

1. En GitHub, abre la pestaña **Actions**, entra a la última ejecución verde de **CI** y descarga **Terminal-Morph-macOS** (viene en un .zip con el .dmg).
2. Abre el .dmg y arrastra **Terminal Morph** a Aplicaciones.
3. La app no está firmada con un certificado de Apple, así que la primera vez macOS la bloquea. En la Terminal de siempre ejecuta:

   ```sh
   xattr -cr "/Applications/Terminal Morph.app"
   ```

   y ábrela normalmente.

### Opción B: compilar en tu Mac

Necesitas [Node 22+](https://nodejs.org), [Rust](https://rustup.rs) y las herramientas de Xcode (`xcode-select --install`).

```sh
npm install
npm run tauri dev      # abre la app en modo desarrollo
npm run tauri build    # genera el .app y el .dmg en src-tauri/target/release/bundle
```

## Estructura

- `src-tauri/src/pty.rs`: abre los shells (PTY) y manda su salida a la interfaz.
- `src/app.ts`: pestañas, paneles y atajos.
- `src/layout.ts`: el árbol de paneles divididos.
- `src/themes.ts`, `src/settings.ts`, `src/settings-panel.ts`: temas y ajustes.
- `npm run dev` abre la interfaz en el navegador con un shell de demostración, útil para probar el diseño.

## Plan

1. ~~Alcance y maqueta visual~~
2. **Terminal base para Mac** (este paso)
3. Herramientas de desarrollo: proyectos, explorador y editor, Git, métricas, SSH
4. Espacio de IA: sesiones de agentes, diffs para aprobar, Docker e idiomas
