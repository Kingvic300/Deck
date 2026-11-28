# Deck terminal (generated): run your own .zprofile.
if [[ -n $_deck_user_zdotdir ]]; then ZDOTDIR=$_deck_user_zdotdir; else unset ZDOTDIR; fi
[[ -r ${ZDOTDIR:-$HOME}/.zprofile ]] && source "${ZDOTDIR:-$HOME}/.zprofile"
_deck_user_zdotdir=${ZDOTDIR-}
ZDOTDIR=$_deck_zdotdir
