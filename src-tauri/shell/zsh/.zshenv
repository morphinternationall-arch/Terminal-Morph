# Terminal Morph: integración con zsh. Carga tu configuración de siempre
# (~/.zshenv, ~/.zprofile, ~/.zshrc, ~/.zlogin) sin modificar tus archivos.
MORPH_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="${MORPH_USER_ZDOTDIR:-$HOME}"
[[ -f "$ZDOTDIR/.zshenv" ]] && source "$ZDOTDIR/.zshenv"
MORPH_USER_ZDOTDIR="$ZDOTDIR"
ZDOTDIR="$MORPH_ZDOTDIR"
