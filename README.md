# Terminal Morph

Terminal personalizable para macOS: pestañas, paneles divididos, temas y fuentes a tu gusto. Hecha con [Tauri 2](https://tauri.app) (Rust) y [xterm.js](https://xtermjs.org), así que abre rápido y usa poca memoria.

![Terminal Morph con dos paneles: historial de Git a la izquierda y calendario a la derecha](docs/capturas/principal.png)

## Qué tiene hoy

- Shell real por panel (zsh o tu `$SHELL`, como shell de login para que cargue tu PATH).
- Pestañas y paneles divididos a la derecha o abajo, con divisores que se arrastran (doble clic los centra).
- 10 temas (Morph Noche, Morph Día, Bosque, Tinta, Arena, Brasa, Marea, Grafito, Ciruela y Alto contraste) y **editor de temas**: duplica cualquiera y cambia fondo, texto, cursor, selección, acento y los 16 colores ANSI.
- Personalización a fondo (Ajustes, ⌘,): fuente, tamaño, grosor normal y de negrita, espacio entre letras, interlineado, contraste mínimo, cursor, márgenes, campana (destello, sonido o nada), copiar al seleccionar, shell propio, historial y Option como Meta. En macOS además: **fondo translúcido** y desenfoque detrás de la ventana. Todo se guarda solo.
- Lo que escribes se ve **subrayado y en otro color** (elige cuál) que la salida de los comandos (zsh, bash y PowerShell), sin tocar tus archivos de configuración.
- **Vista de chat** (Ajustes › Escritura y chat): tus comandos salen a la derecha y las respuestas a la izquierda, en burbujas con colores, código de salida y duración. Abajo queda la zona para escribir. Funciona con zsh y bash; vim, htop y las sesiones de IA se ven a pantalla completa como siempre. Clic en un comando lo vuelve a escribir.
- **Pestañas que se recuerdan**: al reabrir la app vuelven tus pestañas, divisiones, carpetas y nombres. Las que cierras una por una no vuelven.
- **Arrastrar pestañas** con el ratón para cambiarlas de orden. Si sueltas una fuera de la ventana (o bien abajo de la barra), se abre en una **ventana nueva** con el mismo shell corriendo.
- **Renombrar pestañas** con doble clic (Enter guarda, Esc cancela; vacío vuelve al título del shell).
- **Ocultar pestañas** (icono "—" al pasar el ratón o ⌘⇧H): la pestaña sale de la barra pero **sigue corriendo** (útil para `caffeinate`, servidores, descargas). Aparece en "Ocultas" del panel lateral con un punto verde si está imprimiendo algo; clic para volver a mostrarla.
- **Archivar pestañas** (icono al pasar el ratón o ⌘⇧A): se guardan con su nombre, divisiones, carpetas y lo último que mostraba cada panel. Aparecen en "Archivadas" del panel lateral; al reabrir, el texto anterior se ve atenuado arriba del shell nuevo.
- Enlaces clicables y render por GPU (WebGL).
- **Para programar en JavaScript, TypeScript, Python, Go, Rust, PHP, Ruby, Java, Kotlin, C#, C, C++ y Swift**:
  - **Scripts del proyecto con un clic**: la sección "Proyecto" del panel lateral lee `package.json` (con npm, pnpm, yarn o bun según el archivo de bloqueo), `deno.json`, `pyproject.toml` (uv, poetry, pdm, poe, hatch), `manage.py` de Django, pytest, `go.mod`, `Cargo.toml`, `composer.json` (y Laravel), `Rakefile` y Rails, Maven, Gradle, soluciones de .NET, `CMakeLists.txt`, `meson.build`, `Package.swift`, `Makefile` y `justfile`. Clic corre el script en una pestaña nueva en la carpeta del proyecto; ⌨ lo escribe en la terminal activa. También muestra la versión del lenguaje que pide el proyecto (`.nvmrc`, `.python-version`, `.ruby-version`, `rust-toolchain.toml`, `.tool-versions`, `go.mod`…) y, en Node y Python, avisa si la terminal usa otra.
  - **Entorno automático** (Ajustes › Escritura y chat): al entrar a una carpeta con `.venv` (o `venv`) se activa solo, y con `.nvmrc` / `.node-version` cambia la versión de Node con fnm o nvm. Al salir se desactiva; un entorno que activaste tú no se toca. La pestaña muestra lo activo, p. ej. `py 3.12 · node 22`. Funciona con zsh, bash y PowerShell.
  - **Panel de pruebas** (Vitest, Jest, pytest, `go test`, `cargo test`, PHPUnit, Pest, RSpec, Minitest, Rails, Maven, Gradle, `dotnet test`, CTest y `swift test`): "Correr" las corre en una pestaña y el panel lateral muestra cuántas pasaron y cuáles fallaron, con su mensaje; clic abre la prueba en el editor en su línea. "Repetir fallidas" corre solo las que fallaron (o sus archivos, según la herramienta).
  - **Formatear al guardar** en el editor con el formateador del proyecto: Prettier o Biome (de `node_modules`), Ruff o Black (si `pyproject.toml` los configura), `gofmt`, `rustfmt`, Pint o PHP CS Fixer, y RuboCop (si hay `.rubocop.yml`; solo espacios y sangría), google-java-format, ktlint, CSharpier, clang-format, SwiftFormat y swift-format (si el proyecto los usa y están instalados). Si el proyecto no tiene formateador, se guarda tal cual. Se apaga en Ajustes.
  - **Sugerencias y errores mientras escribes** en el editor, para Python, JavaScript y TypeScript: autocompletado con documentación e imports automáticos, errores subrayados (F8 va al siguiente), parámetros al abrir un paréntesis, tipos al pasar el ratón e ir a la definición (F12). La primera vez que abres un archivo de cada lenguaje, el botón "Activar sugerencias" descarga su motor (10 a 16 MB: [TypeScript 7](https://github.com/microsoft/TypeScript) y [ty](https://github.com/astral-sh/ty)); no necesita Node ni Python instalados. Python usa el `.venv` del proyecto. En Mac, las de JavaScript y TypeScript piden macOS 13 o más nuevo. Se apaga en Ajustes › Escritura y chat.
  - **▶ Correr** en el editor: guarda y corre el archivo en una pestaña nueva (`python3`, `uv run python`, `node`, `tsx`, `bun`, `deno`, `bash`, `go run`, `cargo run`, `php`, `ruby`, `./gradlew run`, `dotnet run`, `swift run`, CMake…). En la paleta: "Consola de Python" y "Consola de Node", y las de PHP, Ruby y Java en sus proyectos.
  - **Depurador** para Python, JavaScript y TypeScript (F5 o "Depurar" en el editor): clic a la izquierda de un número de línea (o F9) pone un punto de pausa; el programa se detiene ahí y se ven sus valores, las llamadas y su salida. Se avanza línea por línea (F10), entrando (F11) o saliendo (⇧F11) de las funciones. Al pasar el ratón sobre una variable se ve su valor, doble clic en el panel lo cambia, y se pueden vigilar expresiones. Sin puntos de pausa se detiene en la primera línea, y también donde el programa falle. No hay que instalar nada: usa el inspector de Node y, en Python (3.8 o más nuevo), un archivo propio. Los `.ts` corren con `tsx`, igual que "Correr". Bun y Deno todavía no.
  - **Dependencias**: botones para ver las desactualizadas (`npm/pnpm/yarn/bun outdated`, `uv pip list --outdated`, `poetry show --outdated`…) y las vulnerables (`npm audit`, `pip-audit`, `govulncheck`, `cargo audit`, `composer audit`, `bundle-audit`, `dotnet list package`). En Maven solo las desactualizadas; en Gradle no hay botones. `pip-audit`, `cargo audit` y `bundle-audit` se instalan aparte.
  - **Errores clicables**: las rutas en la salida de tsc, ESLint, Vitest, Jest, Node, pytest, Python, Rust, Go, PHP, Ruby, Java, Kotlin, C#, C, C++ o Swift (`src/app.ts:42:7`, `File "x.py", line 7`…) se subrayan al pasar el ratón; clic abre el archivo en el editor en esa línea.
- Panel lateral (⌘B o el botón junto al logo) con selector Terminal | IA:
  - **Proyectos**: agrega carpetas y ábrelas en una pestaña nueva con un clic.
  - **Archivos** de la carpeta donde estás: clic en carpeta la abre, doble clic hace `cd`, clic en archivo lo abre en el editor (⌥ clic pega su ruta).
  - **Git**: rama, commits por subir o bajar, archivos cambiados y el **historial con gráfica** de ramas y merges.
  - **SSH**: tus hosts de `~/.ssh/config`, un clic abre la conexión en otra pestaña. Con la llave 🔑 guardas la contraseña en el Llavero de macOS (o el Administrador de credenciales en Windows) y se escribe sola cuando ssh la pide; la contraseña nunca pasa por la interfaz al conectar.
  - Cada sección (archivos, puertos, Git, Docker…) va en su propio cuadro con borde del color de acento y muestra unos 5 renglones; lo demás se ve con scroll dentro del cuadro.
  - El borde derecho del panel se arrastra para cambiar su ancho.
- Editor de archivos con colores de sintaxis para decenas de lenguajes, varios archivos abiertos, buscar (⌘F) y deshacer. ⌘S guarda, ⌘W cierra el archivo, Esc vuelve a la terminal.
- CPU, GPU (macOS), RAM y red (bajada/subida) en vivo en la barra inferior; eliges cuáles en Ajustes › Terminal.
- **Espacio de IA** (modo IA del panel lateral, ⌘I):
  - **Sesiones** de Claude Code, Codex o cualquier otro comando, cada una en su pestaña (✦). El punto verde indica que está trabajando y el amarillo que espera.
  - **Copia aislada** opcional: la sesión trabaja en un `git worktree` con su propia rama (`morph/<nombre>`), junto al repo en `.morph-worktrees/`, así varias sesiones no se pisan.
  - **Permisos**: «Preguntar» (el agente pide permiso para editar o correr comandos) o «Automático» (edita la carpeta sin preguntar; Claude con `acceptEdits`, Codex con `-a never -s workspace-write`).
  - **Revisar cambios**: lista de archivos con su diff; aprueba o rechaza cada uno, guarda lo aprobado como commit e integra la rama en la de origen. Cerrar la sesión borra la copia.
  - **Instrucciones guardadas**: un clic las escribe en la sesión activa.
  - Las sesiones se recuerdan; al reabrir una cerrada se retoma la conversación anterior (`claude --continue`, `codex resume --last`).
- **Docker** en el panel lateral: tus contenedores agrupados por proyecto de compose, con arrancar, detener, reiniciar, ver logs y abrir una terminal dentro. Funciona con Docker Desktop, OrbStack, Colima o Rancher Desktop.
- **Paleta de comandos** (⌘K en Mac, Ctrl+Shift+P en Windows): busca y abre pestañas (también ocultas y archivadas), sesiones de IA, proyectos, hosts SSH, contenedores de Docker (logs, terminal, arrancar/detener), temas, espacios de trabajo, acciones y snippets. Búsqueda difusa y sin acentos.
- **Snippets con campos**: comandos guardados como `git checkout -b fix/{{ticket}}` o `kubectl logs -n {{entorno:staging}}`; al elegirlos, la paleta pide los campos y los corre (⌥↵ los escribe sin correr). Se crean y editan desde la paleta.
- **Historial de comandos** de todas las pestañas (se guarda entre sesiones): en la paleta (⌘⇧F lo abre directo) se filtra por texto del comando o de su salida, solo errores o esta carpeta. ↵ vuelve a correr, ⌥↵ lo escribe sin correr, ⇧↵ copia comando y salida en Markdown.
- **Espacios de trabajo con nombre**: guarda las pestañas (con divisiones, carpetas y ocultas), los archivos del editor y el panel lateral bajo un nombre ("Backend API", "Infra") y cambia entre ellos desde la paleta. Si hay procesos corriendo, pregunta si cerrarlos o dejarlos ocultos.
- **Vista de chat** con filtros (Todos, Solo errores, Salida larga) y "Copiar como Markdown" en cada respuesta.
- **Campo de texto en la vista de chat**: abajo hay un campo vacío como el de un chat. Enter ejecuta, ⇧Enter agrega una línea, ↑ y ↓ recorren los comandos anteriores (como en Terminal de macOS) y las flechas nunca escriben `^[[A`. Mientras corre un comando, la salida aparece en vivo arriba y lo que escribas va al proceso (Ctrl+C lo detiene); si pide contraseña, el campo la oculta. Tab y Ctrl+R pasan a la terminal para completar o buscar, y los programas interactivos (menús con flechas, barras de progreso, vim) la muestran solos.
- **Sesiones de IA más claras**: cada pestaña de sesión muestra su estado (trabajando, esperando aprobación, con error, cambios listos o en espera) con un punto de color; si un agente pide permiso mientras ves otra pestaña, la suya se ilumina. Botón "Revisar N" directo en la pestaña cuando hay archivos cambiados, y badges `:PUERTO` con los servidores que levantó la sesión (clic para abrir en el navegador, × para detenerlo).
- **Cierre limpio**: al cerrar una sesión de IA se terminan todos sus procesos (de los hijos hacia arriba, primero SIGTERM y a los 1.5 s SIGKILL), también los que quedaron corriendo dentro de su copia aislada. Si algo sobrevive, el panel IA ofrece "Forzar cierre".
- **Contexto en las instrucciones guardadas**: `@git-diff`, `@git-status`, `@tree` y `@last-error` (el último comando que falló y su salida) se reemplazan por su contenido al enviarlas. Una instrucción puede ser solo de un proyecto.
- **Puertos en uso** en el panel lateral: qué proceso escucha en cada puerto local, en qué carpeta corre y su PID. Botón ↗ para abrirlo en el navegador, ✕ para terminarlo (pide confirmar con un segundo clic) y clic en la fila para abrir una terminal en su carpeta.
- **Entorno (.env)**: al entrar a una carpeta con `.env`, `.env.local`, `.env.staging`… se listan sus variables con los valores ocultos (puedes mostrarlos). Avisa qué claves de `.env.example` faltan, y "Cargar" mete las variables de un archivo en la terminal activa sin imprimir sus valores.
- **Visor de logs**: el botón ≡ de Docker abre `docker logs -f` en un visor con filtros (Todo, Errores, Avisos, Marcadas), búsqueda de texto, auto-scroll que se pausa al subir y clic para marcar líneas. ⌘⇧L abre el mismo visor sobre la salida de la pestaña activa (en vivo).
- **Modo zen** (⌘⇧Enter, Windows: Ctrl+Shift+Enter): esconde pestañas, panel lateral y barra de estado para dejar solo la terminal. El mismo atajo lo quita.
- **Perfil de rendimiento** (Ajustes › Terminal): Automático, Normal o Ahorro. En ahorro (o en automático cuando la laptop está con batería) las métricas se actualizan cada 6 s, el cursor deja de parpadear y nada se refresca si la ventana no tiene el foco.
- **WebGL solo donde se ve**: las pestañas en segundo plano liberan su contexto WebGL y lo recuperan al volver; menos memoria de video con muchas pestañas.
- **Shells detectados**: en Ajustes › Terminal el campo Shell sugiere los que hay instalados (zsh, bash, fish, nushell; en Windows PowerShell 7, Windows PowerShell, Git Bash, WSL y cmd).
- **Exportar diagnóstico** (paleta › "Exportar diagnóstico"): versión, sistema, shells, herramientas encontradas y errores recientes en Markdown, sin rutas personales ni tokens. Se copia al portapapeles y se puede guardar.
- **Canal de actualizaciones** (Ajustes › Terminal): una URL https a un JSON `{"version":"0.3.1","url":"https://…","notes":"…"}` (opcional `platforms: {"macos": {"url": …}, "windows": {…}}`). La app lo revisa al abrir y cada 24 h y muestra un aviso en la barra de estado si hay versión nueva.
- **Idiomas**: español e inglés (Ajustes › Idioma). Para agregar otro, se traduce `src/i18n.ts`; un test avisa si falta alguna cadena.

## Capturas

| Paleta de comandos (⌘K) | Ajustes y temas (⌘,) | Espacio de IA (⌘I) |
|---|---|---|
| ![Paleta de comandos](docs/capturas/paleta.png) | ![Ajustes con los 10 temas](docs/capturas/ajustes.png) | ![Panel lateral en modo IA](docs/capturas/ia.png) |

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
| ⌘⇧A | Archivar la pestaña (cierra sus procesos) |
| ⌘⇧H | Ocultar la pestaña (sus procesos siguen) |
| ⌘⇧L | Ver la salida de la pestaña en el visor de logs |
| ⌘K (Windows: Ctrl+Shift+P) | Paleta de comandos |
| ⌘⇧F | Buscar en el historial de comandos |
| ⌘⇧Enter | Modo zen |
| ⌘⇧K | Limpiar la pantalla (antes ⌘K) |
| Doble clic en una pestaña | Renombrarla |
| ⌘B | Mostrar u ocultar el panel lateral |
| ⌘I | Cambiar el panel lateral entre Terminal e IA |
| ⌘S / ⌘W / Esc | En el editor: guardar / cerrar archivo / volver a la terminal |
| ⌘, | Ajustes |

## Instalar

### Opción A: descargar la app compilada

1. En GitHub abre **Releases** y, en la versión más reciente, descarga el `.dmg` (Mac) o el `.exe` (Windows).
2. **Mac**: abre el .dmg y arrastra **Terminal Morph** a Aplicaciones.
3. **Windows**: el instalador no está firmado, así que Windows lo bloquea. Antes de abrirlo, haz clic derecho en el `.exe` › **Propiedades**, marca la casilla **Desbloquear** (abajo, en "Seguridad") y presiona **Aceptar**. Luego ábrelo normalmente. Si aun así aparece "Windows protegió su PC", elige **Más información › Ejecutar de todas formas**.

Desde la v0.4.1 la app se actualiza sola al abrirla cuando hay una versión nueva (se puede apagar en Ajustes › Actualizaciones).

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

## Microsoft Store

El paquete `.msix` se arma con `src-tauri/msstore/empaquetar.ps1` y se prueba en el flujo *Microsoft Store*. Los pasos y textos para publicarlo están en [docs/microsoft-store.md](docs/microsoft-store.md).

## Estructura

- `src-tauri/src/pty.rs`: abre los shells (PTY) y manda su salida a la interfaz.
- `src/app.ts`: pestañas, paneles y atajos.
- `src/layout.ts`: el árbol de paneles divididos.
- `src/sidebar.ts`, `src/tools.ts`, `src-tauri/src/tools.rs`: panel lateral (archivos, Git, SSH, métricas).
- `src/editor.ts`, `src/editor-cm.ts`: editor (CodeMirror, se carga al abrir el primer archivo).
- `src/graph.ts`: carriles de la gráfica de commits.
- `src-tauri/src/secrets.rs`: contraseñas SSH en el Llavero.
- `src/i18n.ts`: textos en inglés.
- `src-tauri/src/docker.rs`: panel de Docker.
- `src-tauri/src/local.rs`: puertos en uso, archivos `.env` y logs en vivo.
- `src/logview.ts`: visor de logs con filtros.
- `src/palette.ts`, `src/snippets.ts`, `src/history.ts`: paleta, snippets e historial.
- `src/session-state.ts`: estado de las sesiones de IA, sus puertos y el contexto @….
- `src/agents.ts`, `src/ai-panel.ts`, `src/review.ts`, `src-tauri/src/agents.rs`: Espacio de IA (sesiones, copias aisladas, revisión de cambios).
- `src/themes.ts`, `src/settings.ts`, `src/settings-panel.ts`: temas, temas propios y ajustes.
- `src/chat.ts`: vista de chat (lee las marcas OSC 133 / 1717 que pone la integración con el shell en `src-tauri/shell`).
- `src/workspace.ts`, `src/archive.ts`: pestañas recordadas y archivadas.
- `npm run dev` abre la interfaz en el navegador con un shell de demostración, útil para probar el diseño.

## Plan

1. ~~Alcance y maqueta visual~~
2. ~~Terminal base para Mac~~
3. ~~Herramientas de desarrollo: proyectos, explorador y editor, Git con historial, métricas, SSH con Llavero~~
4. ~~Espacio de IA, Docker e idiomas~~
