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

1. En GitHub, abre la pestaña **Actions**, entra a la última ejecución verde de **CI** y descarga **Terminal-Morph-macOS** (viene en un .zip con el .dmg). En Windows descarga **Terminal-Morph-Windows** y ejecuta el instalador.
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

## Compilar en tus propias computadoras (runners propios)

El flujo de CI compila el .dmg en tu Mac y el instalador .exe en tu PC con Windows, así no gastas minutos de GitHub Actions. Cada máquina se registra una sola vez:

1. En GitHub abre **Settings › Actions › Runners › New self-hosted runner** de este repositorio.
2. Elige **macOS** (o **Windows**) y copia los comandos que aparecen, en la Terminal de la Mac o en PowerShell en Windows. Acepta las etiquetas por defecto: el flujo busca `self-hosted` + `macOS` o `self-hosted` + `Windows`.
3. Para que arranque solo al encender la computadora:
   - Mac: `./svc.sh install && ./svc.sh start` dentro de la carpeta del runner.
   - Windows: al configurar, responde **Y** a "run as service".

Qué necesita cada máquina antes de la primera compilación:

- **Mac**: herramientas de Xcode (`xcode-select --install`). Node y Rust se instalan solos en la primera corrida.
- **Windows**: [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) con "Desarrollo para el escritorio con C++". Node, Rust y WebView2 (ya viene en Windows 10 y 11) se resuelven solos.

Si una de las dos está apagada, su trabajo espera en cola hasta que se encienda. Para una corrida puntual en las máquinas de GitHub (que sí gasta minutos): **Actions › CI › Run workflow** y elige `runner = github`.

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
