#!/bin/zsh
# Contract test: the test-edit pass without Jev (jevAvailability in server/jev.mjs, heuristicTestEditFlags in
# server/jev-integrity.mjs). No network. Usage: zsh test-test-edit-fallback.sh
TD=${RT_TD:-${0:A:h}}
NODE=${NODE:-$(command -v node || ls -d $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | tail -1)}
"$NODE" "$TD/test-edit-fallback.mjs"
