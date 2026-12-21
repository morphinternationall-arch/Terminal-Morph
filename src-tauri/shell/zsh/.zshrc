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
  printf '\e]7;file://%s%s\a' "${HOST}" "${PWD}"
  __morph_env
  printf '\e]133;A\a'
}
__morph_preexec() {
  __morph_ran=1
  printf '\e]1717;cmd;%s\a\e]133;C\a' "${1//[[:cntrl:]]/ }"
}
# Entorno del proyecto: al entrar a una carpeta con .venv lo activa, y con
# .nvmrc / .node-version cambia la versión de Node (fnm o nvm). Solo deshace
# lo que activó él (un venv que activaste a mano se respeta). Avisa a Terminal
# Morph qué hay activo (OSC 1717;env) para mostrarlo en la pestaña.
# Se apaga en Ajustes (MORPH_AUTOENV=0); el aviso sigue.
__morph_env_key=
__morph_env_venv=
__morph_env_node=
__morph_env() {
  [ "$PWD|$VIRTUAL_ENV|$PATH" = "$__morph_env_key" ] && return 0
  local d="$PWD" venv= nodefile= proj= n act ver k v py= nv=
  while [ -n "$d" ] && [ "$d" != "$HOME" ] && [ "$d" != / ]; do
    if [ -z "$venv" ]; then
      for n in .venv venv; do
        if [ -f "$d/$n/pyvenv.cfg" ]; then venv="$d/$n"; break; fi
      done
    fi
    if [ -z "$nodefile" ]; then
      if [ -f "$d/.nvmrc" ]; then nodefile="$d/.nvmrc"; elif [ -f "$d/.node-version" ]; then nodefile="$d/.node-version"; fi
    fi
    [ -f "$d/package.json" ] && proj=1
    if [ -n "$venv" ] && [ -n "$nodefile" ]; then break; fi
    [ -e "$d/.git" ] && break
    d="${d%/*}"
  done
  if [ "${MORPH_AUTOENV:-1}" = 1 ]; then
    if [ -n "$venv" ]; then
      if [ "$VIRTUAL_ENV" != "$venv" ] && { [ -z "$VIRTUAL_ENV" ] || [ "$VIRTUAL_ENV" = "$__morph_env_venv" ]; }; then
        [ -n "$VIRTUAL_ENV" ] && command -v deactivate >/dev/null 2>&1 && deactivate
        act="$venv/bin/activate"
        [ -f "$act" ] || act="$venv/Scripts/activate"
        if [ -f "$act" ]; then . "$act"; __morph_env_venv="$venv"; fi
      fi
    elif [ -n "$__morph_env_venv" ]; then
      [ "$VIRTUAL_ENV" = "$__morph_env_venv" ] && command -v deactivate >/dev/null 2>&1 && deactivate
      __morph_env_venv=
    fi
    if [ "$nodefile" != "$__morph_env_node" ]; then
      ver=
      [ -n "$nodefile" ] && read -r ver < "$nodefile"
      ver="${ver%%[[:space:]]*}"
      if [ -n "$FNM_MULTISHELL_PATH" ] && command -v fnm >/dev/null 2>&1; then
        if [ -n "$ver" ]; then fnm use --silent-if-unchanged "$ver" >/dev/null 2>&1
        elif [ -n "$__morph_env_node" ]; then fnm use default >/dev/null 2>&1; fi
      elif command -v nvm >/dev/null 2>&1; then
        if [ -n "$ver" ]; then nvm use --silent "$ver" >/dev/null 2>&1
        elif [ -n "$__morph_env_node" ]; then nvm use --silent default >/dev/null 2>&1; fi
      fi
      __morph_env_node="$nodefile"
    fi
  fi
  if [ -n "$VIRTUAL_ENV" ] && [ -f "$VIRTUAL_ENV/pyvenv.cfg" ]; then
    while IFS='=' read -r k v; do
      k="${k%%[[:space:]]*}"
      if [ "$k" = version ] || [ "$k" = version_info ]; then
        v="${v#"${v%%[![:space:]]*}"}"
        py="${v%%[![:digit:].]*}"
        break
      fi
    done < "$VIRTUAL_ENV/pyvenv.cfg"
  fi
  if [ -n "$proj$nodefile" ] && command -v node >/dev/null 2>&1; then nv=$(node --version 2>/dev/null); fi
  __morph_env_key="$PWD|$VIRTUAL_ENV|$PATH"
  printf '\e]1717;env;py=%s;venv=%s;node=%s\a' "$py" "${VIRTUAL_ENV##*/}" "$nv"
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
