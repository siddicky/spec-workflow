# Prune old rotated logs
> Status: APPROVED by user on 2026-12-09

## Goal
Rotated logs pile up until the disk is full. Add `prune`, as a function and as a command, which removes the oldest rotated files of one log by number and by total size, and never touches files that someone has put on hold.

## Project state
- Work: existing (a new operation next to `rotate`).
- What exists that the change must fit: `src/naming.mjs` (rotated names), `src/files.mjs` (`listRotated`), `src/manifest.mjs` (`.logrot.json`), `src/errors.mjs` (`LogError` with a `code`), `src/index.mjs` (package entry), `bin/logrot.mjs` (the command).
- Limits: another team is writing the bucket client that `src/upload.mjs` imports; it is not in this repository yet. `src/upload.mjs`, its test and its export from `src/index.mjs` stay as they are, and nothing is put in the client's place. `rotate` and `list` keep their behaviour.

`prune(dir, name, { keep, maxBytes, dryRun })` lives in `src/prune.mjs` and is also exported from `src/index.mjs`.

The *rotated files* of a log are the ones `listRotated` finds. The newer of two is the one with the later stamp or, with the same stamp, the higher number; a file without a number is the first of its second. `.gz` plays no part in the order.

A file is *on hold* when `<dir>/.logrot-hold` names it. That file has one rotated name per line, without `.gz`; the hold also covers the file once it is compressed. Blank lines and lines that start with `#` mean nothing.

## Acceptance criteria
- AC-1: `prune` goes through the rotated files that are not on hold, from newest to oldest, and keeps a file as long as at most `keep` files are kept and their sizes on disk add up to at most `maxBytes`. The first file that does not fit is removed, and so is every older one that is not on hold. An option that is left out sets no limit. 0 is a valid value for both.
- AC-2: files on hold are never removed. They do not count towards `keep` or `maxBytes`.
- AC-3: nothing but rotated files of that log is ever removed: not the active log, not other logs' files, not files with similar names.
- AC-4: `prune` returns `{ removed, kept }`, lists of file names: `removed` from oldest to newest, `kept` from newest to oldest and including the files on hold. With `dryRun: true` it returns the same and changes nothing in the directory.
- AC-5: the manifest loses the entries of the files that were removed. Every other entry stays as it is, also those of other logs and of files that are no longer there. A directory without a manifest or without a hold file is fine; `prune` creates neither.
- AC-6: when `keep` or `maxBytes` is given and is not a non-negative integer, or when neither is given, `prune` throws `LogError` with code `BAD_OPTION` and changes nothing.
- AC-7: `logrot prune <dir> <name> [--keep <n>] [--max-bytes <n>] [--dry-run]` does the same, prints the removed names one per line in the order of AC-4 and exits 0. A value that is not written as a non-negative whole number, or no limit at all, exits 2 with a message on stderr and removes nothing.

## Stakes
- Never acceptable: a file on hold, or a file that is not a rotated log, is deleted.
- Routine scale and workflow: a few hundred rotated files per directory, run every night by cron.
- Acceptable to ship and fix later: wording of messages.
