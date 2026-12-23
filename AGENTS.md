# Command Center engineering

This repository contains the Electron client for macOS, Windows, and Linux. Work from the repository root. Use Node 22 and the dependency-free validation, syntax checks, and tests in [README.md](README.md). GitHub Actions handles dependency installation and runs the checks and tests. Keep packaging in the separate [Desktop packages](.github/workflows/packages.yml) workflow, with signing off by default and failing when its credentials are missing. Leave publishing and deployment out of CI.

Keep calls to the Worker in `blastoinc/command-center` behind [src/api-client.js](src/api-client.js) and the [v1 contract](contracts/api-v1.json). Preserve HTTPS, redirect rejection, sandboxing, and IPC sender validation. Keep credentials out of the renderer, source, fixtures, and logs. The Worker owns authorization, confirmation, and model selection.

Treat Core sign-in as optional and keep `COMMAND_CENTER_SESSION` working without it. Keep the `sso` blocks in the service spec and v1 contract aligned. Accept only HTTPS Core endpoints on the issuer's origin, reject redirects in discovery and token requests, and check state, nonce and the ID token claims. Always request the `desktop` surface. Keep access, refresh and ID tokens in main-process memory and return only state and error codes over IPC. After a Core sign-in, never fall back to a launch session. Test discovery, the callback, refresh, sign-out and the launch session.

Keep preview self-contained and limited to unpackaged builds. When refreshing the vendored modules, preserve the role and scope tests. Test changes to resource visibility across tenants, stores, teams, products, audit records, conversations, and handoffs.

Ship only compiled output to customers. [scripts/bundle-app.mjs](scripts/bundle-app.mjs) minifies the app into `dist-app/`, which ships with the frozen help, `LICENSE` and `package.json`. Never package `src/`, `preview/`, `contracts/`, `test/`, `spec/`, `scripts/` or source maps. Keep [scripts/verify-compiled.mjs](scripts/verify-compiled.mjs) in CI and in every packaging job before upload, and update its file list with the bundle. Keep `npm start` and the tests running from `src/`.

Keep both BlastoSpec v5 files in sync with the client. Preserve the official names Command Center, Command Center Mobile, and Command Center Web in every locale. Keep the English and Spanish keys and placeholders aligned, use formal Spanish (usted), and preserve the frozen help in docs/en.md and docs/es.md. They are the only documentation files that ship in the app.

Treat Core Trust & Guardrails as optional. Keep the operation list in the service spec and v1 contract aligned. Require discovered v1 flags for individual controls. Use only the configured HTTPS origin for each session. Keep lease tokens in main-process memory and let Core enforce tenant, owner, MFA, risk and usage checks. Test missing capabilities, partial support and credential isolation.
