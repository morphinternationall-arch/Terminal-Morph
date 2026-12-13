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
# Último en PROMPT_COMMAND: carpeta, inicio del prompt y color de lo que escribes.
command -v cygpath >/dev/null 2>&1 && __morph_cygpath=1
__morph_prompt() {
  # Git Bash: /c/Users/x → C:/Users/x, para que Windows entienda la ruta.
  local d="$PWD"
  [ -n "$__morph_cygpath" ] && d=$(cygpath -m "$PWD")
  case "$d" in /*) ;; *) d="/$d" ;; esac
  printf '%s\e]7;file://%s%s\a\e]133;A\a' "$__morph_off" "${HOSTNAME}" "$d"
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
