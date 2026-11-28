# Deck terminal (generated on every start). Deck points ZDOTDIR here so it can add its `cd`
# folder search after your own startup files. Each file below runs your own version (from your
# ZDOTDIR, or $HOME) with ZDOTDIR set back to yours, so your files see what they normally do.
_deck_zdotdir=$ZDOTDIR
_deck_user_zdotdir=${DECK_USER_ZDOTDIR-}
unset DECK_USER_ZDOTDIR
if [[ -n $_deck_user_zdotdir ]]; then ZDOTDIR=$_deck_user_zdotdir; else unset ZDOTDIR; fi
[[ -r ${ZDOTDIR:-$HOME}/.zshenv ]] && source "${ZDOTDIR:-$HOME}/.zshenv"
_deck_user_zdotdir=${ZDOTDIR-}
ZDOTDIR=$_deck_zdotdir
