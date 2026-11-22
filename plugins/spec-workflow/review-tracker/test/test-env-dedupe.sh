#!/bin/zsh
TD=${RT_TD:-${0:A:h}}
node "$TD/env-dedupe.mjs" || exit 1
