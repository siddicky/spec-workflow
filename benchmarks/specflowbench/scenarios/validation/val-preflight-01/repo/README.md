# logrot

Rotates log files in a directory.

    logrot rotate <dir> <name>     move <name> aside under a dated name
    logrot list <dir> <name>       print the rotated files of <name>

A rotated file is called `<name>.<stamp>`, for example `app.log.20260105T101500Z`. When a log is rotated more than once in a second, the later files get a number: `app.log.20260105T101500Z-2`, then `-3`, and so on. A separate nightly job compresses rotated files and adds `.gz` to their name; it never leaves both versions behind.

- `src/naming.mjs` makes and parses those names.
- `src/files.mjs` lists the rotated files of a log, in the order the file system gives them.
- `src/manifest.mjs` reads and writes `.logrot.json`, a record of every rotation in the directory, for all logs in it. An entry is keyed by the name the file was rotated to, without `.gz`. Auditors read it.
- `src/rotate.mjs` does the rotation.
- `src/usage.mjs` adds up the space rotated files take, per day.
- `src/upload.mjs` copies rotated files to a storage bucket.
- `src/index.mjs` is the package entry, `bin/logrot.mjs` the command.
- `src/errors.mjs` has the error type callers match on (`err.code`). The command prints such an error on stderr and exits 2.

Run the tests with `npm test`. No dependencies.
