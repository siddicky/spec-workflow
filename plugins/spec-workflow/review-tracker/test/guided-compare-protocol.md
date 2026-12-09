# Transition-guided versus seeded replay

A block consists of two episodes for each base seed, one per arm. Every episode runs a clean control and each held-out mutant in fresh tracker copies. The arms share the tool-call budget and count only search calls toward it. A final sequence can overrun the budget. Record shrink and confirmation calls separately. Neither arm loads saved tapes or counterexamples at the start.

A reproducible failure on a mutant is a detection. A failure on a clean copy is a false positive. Count a surviving mutant as undetected. List infrastructure failures, interrupted rows, and rows never started separately, and count them as undetected. Keep the original and shrunk tapes for replay. Report individual outcomes, transition coverage, actual calls, and elapsed time for both arms. Freeze the two mutant-set digests before any row starts.
