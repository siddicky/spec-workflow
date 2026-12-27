A retry after a timeout never makes the provider record a second successful charge for one purchase.
Bounds: up to two attempts per purchase; a response may be late or lost.
Assumptions: the provider honours a key it has seen.
Rules: AtMostOneCharge
