ZDOTDIR="$MORPH_USER_ZDOTDIR"
[[ -f "$ZDOTDIR/.zshrc" ]] && source "$ZDOTDIR/.zshrc"
ZDOTDIR="$MORPH_ZDOTDIR"

# Marcas para Terminal Morph en cada prompt:
#   OSC 7         carpeta actual (explorador de archivos y Git del panel lateral)
#   OSC 133 A/C/D inicio del prompt, inicio de la salida y fin del comando
#   OSC 1717      texto del comando (para la vista de chat)
__morph_ran=0
__morph_precmd() {
  local ec=$?
  if (( __morph_ran )); then printf '\e]133;D;%s\a' "$ec"; __morph_ran=0; fi
  printf '\e]7;file://%s%s\a\e]133;A\a' "${HOST}" "${PWD}"
}
__morph_preexec() {
  __morph_ran=1
  printf '\e]1717;cmd;%s\a\e]133;C\a' "${1//[[:cntrl:]]/ }"
}
autoload -Uz add-zsh-hook
# precmd va primero para leer el código de salida antes que otros hooks.
precmd_functions=(__morph_precmd ${precmd_functions:#__morph_precmd})
add-zsh-hook preexec __morph_preexec

# Lo que escribes se ve en otro color y/o subrayado, así se distingue de lo
# que responde la terminal.
() {
  local style=()
  [[ "${MORPH_HIGHLIGHT:-1}" == 1 ]] && style+=("fg=${MORPH_CMD_COLOR:-magenta}")
  [[ "${MORPH_UNDERLINE:-0}" == 1 ]] && style+=(underline)
  if (( ${#style} )); then
    zle_highlight=("${(@)zle_highlight:#default:*}" "default:${(j:,:)style}")
  fi
}
