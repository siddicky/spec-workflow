#!/bin/zsh
# Property pins (property-pins.mjs): a pin marked [property: model] is decided by a model checker, and its files are bound to
# the plan by digest. Classifier and credit, binding through the real lane-iter and wave-merge, placement of the model files,
# the plan parser, the wave gate's AC list, build preflight and the prompts. The model checker is a shell script: no Java.
# The node test prints its own "N passed, M failed" summary line.
TD=${RT_TD:-${0:A:h}}
node "$TD/property-pins.mjs" || exit 1
