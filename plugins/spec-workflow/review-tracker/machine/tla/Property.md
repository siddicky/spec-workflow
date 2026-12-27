No gate opens, no task is done and no build completes without the evidence for it.
Bounds: one plan task, at most one repair, finding or operator task beside it at a time, two iterations per lane, two lanes per wave.
Assumptions: the workers' results are what the tracker reads (a receipt is not forged); nothing outside the build moves its head or branches; the container runtime answers.
Rules: P2Done, P2Gate, P2Finding, P2Complete
