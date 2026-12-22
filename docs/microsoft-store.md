# Publicar en Microsoft Store

Microsoft firma el paquete `.msix` al publicarlo, así que no hace falta comprar un certificado.

## Pasos en Partner Center

1. **Cuenta**: regístrate en <https://storedeveloper.microsoft.com/home> como empresa (gratis).
2. **Reservar el nombre**: *Aplicaciones y juegos › Nuevo producto › MSIX o PWA* y escribe `Terminal Morph`.
3. **Identidad**: en *Administración de productos › Identidad del producto* copia los tres datos a `src-tauri/msstore/identidad.json`, idénticos (importan mayúsculas y espacios):

   | Partner Center | `identidad.json` |
   |---|---|
   | Package/Identity/Name | `name` |
   | Package/Identity/Publisher (`CN=…`) | `publisher` |
   | Package/Properties/PublisherDisplayName | `publisherDisplayName` |

4. **Paquete**: el flujo *Microsoft Store* de GitHub Actions lo arma y lo prueba. Descarga el artefacto `Terminal-Morph-Microsoft-Store` y sube el `.msix` **sin** `_virtualizado` en el nombre.
5. **Ficha**: copia los textos de abajo, agrega las capturas y envía a revisión.

La versión del paquete lleva 1 más en el primer número (app 0.4.4 = paquete 1.4.4.0), porque la tienda no acepta versiones que empiecen con 0.

## Permisos restringidos (Opciones de envío)

Microsoft pide explicar cada uno. En inglés, que es como lo lee el equipo de certificación:

**runFullTrust**

> Terminal Morph is a desktop terminal emulator built with Tauri (Win32 + WebView2). It needs full trust to create pseudoconsoles (ConPTY) and start the shells the user already has installed, such as Command Prompt, PowerShell, Git Bash and WSL, with the user's own permissions. It never requests elevation.

**unvirtualizedResources**

> Terminal Morph is a terminal emulator: the shells and command-line tools the user runs inside it are the user's own programs, not part of our package. Those tools (npm, pip, git, winget, code editors) write settings and installed programs to AppData and HKCU and expect other applications to read them. With write virtualization enabled, anything installed or configured from our terminal would be invisible to the rest of the system and deleted when our app is uninstalled, causing data loss for the user. The app itself only writes to its own folder, com.morph.terminal, in AppData.

Si Microsoft no aprueba el segundo, el plan B es subir el paquete `_virtualizado`, que no lo pide.

## Ficha en español

**Descripción breve**: Terminal moderna para Windows con pestañas, paneles divididos, temas a tu gusto y un espacio para trabajar con agentes de IA.

**Descripción**

> Algunas funciones necesitan programas que se instalan aparte, como Git, Docker, WSL, Claude Code o Codex.
>
> Terminal Morph reúne tus consolas en una sola ventana y la deja a tu gusto.
>
> Abre PowerShell, CMD, Git Bash o WSL en pestañas y paneles divididos. Al volver a abrir la app encuentras tus pestañas y carpetas como las dejaste.
>
> Personalízala con 10 temas, un editor para crear los tuyos, y ajustes de fuente, cursor y márgenes. Si prefieres, usa la vista de chat: tus comandos a la derecha y las respuestas a la izquierda.
>
> Para programar incluye explorador y editor de archivos, estado e historial de Git, contenedores de Docker, conexiones SSH, puertos en uso, y botones para correr scripts y pruebas de tus proyectos.
>
> El espacio de IA abre sesiones de Claude Code o Codex, si ya los tienes instalados, y te deja revisar cada cambio antes de aceptarlo. Sus respuestas las genera una IA en vivo y pueden tener errores; para reportar contenido inapropiado, escribe a la página de soporte.

**Características**: Pestañas y paneles divididos · PowerShell, CMD, Git Bash y WSL · 10 temas y editor de temas · Vista de chat · Git, Docker y SSH en el panel lateral · Paleta de comandos y snippets · Español e inglés

**Palabras clave**: terminal, consola, línea de comandos, programación, desarrollo, pestañas, temas (la tienda no permite nombres de otros productos)

## Ficha en inglés

**Short description**: A modern terminal for Windows with tabs, split panes, your own themes and a workspace for AI agents.

**Description**

> Some features need programs installed separately, such as Git, Docker, WSL, Claude Code or Codex.
>
> Terminal Morph brings your consoles into one window and lets you make it yours.
>
> Open PowerShell, Command Prompt, Git Bash or WSL in tabs and split panes. When you reopen the app, your tabs and folders are back where you left them.
>
> Choose from 10 themes or build your own, and adjust fonts, cursor and margins. Prefer a conversation? Chat view puts your commands on the right and the output on the left.
>
> For development, it includes a file explorer and editor, Git status and history, Docker containers, SSH connections, ports in use, and buttons to run your project's scripts and tests.
>
> The AI workspace opens Claude Code or Codex sessions, if you already have them installed, and lets you review every change before accepting it. Responses are generated live by AI and may contain mistakes; use the support page to report inappropriate content.

## Otros datos

- **Categoría**: Herramientas de desarrollo.
- **Soporte**: `https://github.com/morphinternationall-arch/Terminal-Morph/issues`
- **IA generativa en vivo**: marca que sí en el envío (política 11.16), por el espacio de IA.
- **Política de privacidad**: `https://github.com/morphinternationall-arch/Terminal-Morph/blob/main/docs/privacidad.md`
- **Capturas**: al menos una de 1366 × 768 o más, tomada en Windows. Las de `docs/capturas` son más chicas y no sirven.
- **Notas para certificación**: `No account needed. Open the app and a PowerShell tab starts automatically. Right-click "+" to open Command Prompt or WSL. Claude Code, Codex, Docker, Git and SSH features are optional and need third-party software.`
