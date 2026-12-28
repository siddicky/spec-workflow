# Hidden confirmatory tasks (encrypted)

`confirmatory-tasks.tar.gz.enc` holds the 16 tasks no builder agent may see. Two groups of separate agents wrote them. The study owner has the key; it is not in this repository. `plain.sha256` is the hash of the unencrypted tar, fixed before any real agent ran.

    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass file:<key> -in confirmatory-tasks.tar.gz.enc | gunzip | tar -x -C <private dir>

All 16 pass `signoff.mjs lint`, `qualify` and `plan`. To run them, copy them to `scenarios/<set>/<id>/`, beside `kit/`, outside any builder's view. How hard they are for a real agent has not been measured. The full study needs 80; these 16 are the pilot.
