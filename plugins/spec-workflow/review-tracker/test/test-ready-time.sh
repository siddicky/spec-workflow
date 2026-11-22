#!/bin/zsh
TD=${RT_TD:-${0:A:h}}
node "$TD/ready-time.mjs" || exit 1
