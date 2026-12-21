# Terminal Morph: integración con bash. Imita un shell de login, avisa la
# carpeta actual (OSC 7), marca prompts y comandos (OSC 133, para la vista de
# chat) y colorea o subraya lo que escribes.
[ -f /etc/profile ] && . /etc/profile
__morph_loaded=
for __f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [ -f "$__f" ]; then . "$__f"; __morph_loaded=1; break; fi
done
[ -z "$__morph_loaded" ] && [ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"
unset __f __morph_loaded

__morph_on=
[ "${MORPH_HIGHLIGHT:-1}" = 1 ] || [ "${MORPH_UNDERLINE:-0}" = 1 ] && __morph_on=$'\e['"${MORPH_CMD_SGR:-35}"'m'
__morph_off=$'\e[0m'

# Primero en PROMPT_COMMAND: lee el código de salida del último comando.
__morph_status() {
  local ec=$?
  printf '\e]133;D;%s\a' "$ec"
  return $ec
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

# Último en PROMPT_COMMAND: carpeta, inicio del prompt y color de lo que escribes.
command -v cygpath >/dev/null 2>&1 && __morph_cygpath=1
__morph_prompt() {
  # Git Bash: /c/Users/x → C:/Users/x, para que Windows entienda la ruta.
  local d="$PWD"
  [ -n "$__morph_cygpath" ] && d=$(cygpath -m "$PWD")
  case "$d" in /*) ;; *) d="/$d" ;; esac
  printf '%s\e]7;file://%s%s\a' "$__morph_off" "${HOSTNAME}" "$d"
  __morph_env
  printf '\e]133;A\a'
  if [ -n "$__morph_on" ]; then
    case "$PS1" in
      *"$__morph_on\\]") ;;
      *) PS1="${PS1}\\[${__morph_on}\\]" ;;
    esac
  fi
  __morph_at_prompt=1
}
__morph_cmd() {
  local c="$1"
  c="${c//[[:cntrl:]]/ }"
  printf '%s\e]1717;cmd;%s\a\e]133;C\a' "$__morph_off" "$c"
}
PROMPT_COMMAND="__morph_status${PROMPT_COMMAND:+;$PROMPT_COMMAND};__morph_prompt"

if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
  # PS0 se imprime justo antes de correr el comando.
  __morph_ps0() {
    local h
    h=$(HISTTIMEFORMAT= builtin history 1)
    h="${h#"${h%%[![:space:]]*}"}"
    __morph_cmd "${h#*[0-9]  }"
  }
  PS0='$(__morph_ps0)'"${PS0}"
else
  # bash 3 (el de macOS): la trampa DEBUG corre antes de cada comando.
  __morph_debug() {
    [ -n "$__morph_at_prompt" ] || return
    __morph_at_prompt=
    __morph_cmd "$BASH_COMMAND"
  }
  trap '__morph_debug' DEBUG
fi
