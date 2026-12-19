# Deck terminal (generated): run your own .zshrc, add Deck's `cd` folder search, then hand
# ZDOTDIR back to you so .zlogin and any zsh you start from here use your own files.
if [[ -n $_deck_user_zdotdir ]]; then ZDOTDIR=$_deck_user_zdotdir; else unset ZDOTDIR; fi
[[ -r ${ZDOTDIR:-$HOME}/.zshrc ]] && source "${ZDOTDIR:-$HOME}/.zshrc"
_deck_user_zdotdir=${ZDOTDIR-}
source "${_deck_zdotdir:h}/deck-cd.sh"
# Leave cd alone if your own setup already replaced it (an alias, zoxide, a function).
if [[ $(whence -w cd) == "cd: builtin" ]]; then
  function cd { __deck_cd "$@"; }
fi
# Remember visited folders for `cd` ranking, whichever way you change folder.
autoload -Uz add-zsh-hook && add-zsh-hook chpwd __deck_record
if [[ -n $_deck_user_zdotdir ]]; then export ZDOTDIR=$_deck_user_zdotdir; else unset ZDOTDIR; fi
unset _deck_zdotdir _deck_user_zdotdir
# Sandbox tab: say so in every prompt, so it is never mistaken for a real terminal.
if [[ -n ${DECK_SANDBOX-} ]]; then
  PROMPT='%F{yellow}[sandbox%(1j. %j jobs.)]%f %F{cyan}%~%f %# '
  RPROMPT="%F{8}${DECK_SANDBOX}%f"
fi
