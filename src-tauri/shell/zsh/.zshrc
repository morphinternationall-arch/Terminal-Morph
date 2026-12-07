ZDOTDIR="$MORPH_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"
ZDOTDIR="$MORPH_ZDOTDIR"

# Avisa a Terminal Morph la carpeta actual (OSC 7) en cada prompt, para el
# explorador de archivos y el estado de Git del panel lateral.
__morph_osc7() { printf '\e]7;file://%s%s\a' "${HOST}" "${PWD}" }
autoload -Uz add-zsh-hook
add-zsh-hook precmd __morph_osc7

# Lo que escribes se ve en otro color (magenta del tema), así se distingue
# de lo que responde la terminal.
if [[ "${MORPH_HIGHLIGHT:-1}" == 1 ]]; then
  zle_highlight=("${(@)zle_highlight:#default:*}" "default:fg=${MORPH_CMD_COLOR:-magenta}")
fi
