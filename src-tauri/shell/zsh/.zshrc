ZDOTDIR="$MORPH_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"
ZDOTDIR="$MORPH_ZDOTDIR"

# Lo que escribes se ve en otro color (magenta del tema), así se distingue
# de lo que responde la terminal.
zle_highlight=("${(@)zle_highlight:#default:*}" "default:fg=${MORPH_CMD_COLOR:-magenta}")
