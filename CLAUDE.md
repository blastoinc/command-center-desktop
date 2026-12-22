# Command Center

Follow [AGENTS.md](AGENTS.md) and the [review commands](README.md#development) for this Electron client on macOS, Windows, and Linux. Run dependency-free checks with Node 22. GitHub Actions installs dependencies and runs syntax checks and tests.

The main process calls the Worker in `blastoinc/command-center` through the [v1 contract](contracts/api-v1.json). Keep the session private to that process. Keep deterministic actions independent of Astra and the local preview independent of any other checkout. Preserve the BlastoSpec v5 files, literal product names, formal Spanish, and frozen English and Spanish help.
