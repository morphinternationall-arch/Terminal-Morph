# Terminal Morph: integración con bash. Imita un shell de login y luego
# colorea lo que escribes para distinguirlo de la salida.
[ -f /etc/profile ] && . /etc/profile
__morph_loaded=
for __f in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [ -f "$__f" ]; then . "$__f"; __morph_loaded=1; break; fi
done
[ -z "$__morph_loaded" ] && [ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"
unset __f __morph_loaded

__morph_on=$'\e[35m'
__morph_off=$'\e[0m'
__morph_ps1() {
  printf '%s' "$__morph_off"
  case "$PS1" in
    *"$__morph_on\\]") ;;
    *) PS1="${PS1}\\[${__morph_on}\\]" ;;
  esac
}
PROMPT_COMMAND="${PROMPT_COMMAND:+$PROMPT_COMMAND;}__morph_ps1"
if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) )); then
  PS0="${__morph_off}${PS0}"
else
  trap 'printf "%s" "$__morph_off"' DEBUG
fi
