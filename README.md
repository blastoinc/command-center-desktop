# Command Center

Command Center is the Electron app for macOS, Windows, and Linux. It shows a workspace's bots, standards, and pending approvals. The desktop client uses the same Worker API as Command Center Mobile and Command Center Web.

Command Center is free, with no license key, plan or limit. AI providers and hosting companies may still charge you for what your workspace uses.

Download it from [blasto.dev/download](https://blasto.dev/download/) or the [latest GitHub Release](https://github.com/blastoinc/command-center-desktop/releases/latest). See [how versions are published](docs/distribution.md). The app does not update itself.

## Connected mode

The signed-out screen asks for one self-hosted **Blasto URL**. Bare hostnames become `https://`. `http://localhost` and `http://127.0.0.1` are allowed. Command Center never fills in a hosted Blasto address. The last entered URL is remembered on this device.

The launching environment can still supply a trusted origin in `COMMAND_CENTER_URL` and a workspace session in `COMMAND_CENTER_SESSION`. The Electron main process uses the [v1 contract](contracts/api-v1.json) to call the Worker in [blastoinc/command-center](https://github.com/blastoinc/command-center). It sends a bearer token, `X-Surface: desktop`, and the selected language. The Worker binds the surface to the authenticated session. The header is advisory and cannot override that binding. Redirects are disabled. The sandboxed renderer receives results through the preload bridge and never receives the session.

The Worker authorizes each action. Review who a change applies to and the impact of a sensitive action before confirming it. The main process listens for refresh signals at `/api/sync/stream` and reconnects after interruptions. The renderer requests a fresh view on each signal and every 30 seconds.

## Blasto Core sign-in

When the Worker reports `sso_enabled`, the signed-out card shows **Sign in with Blasto Core**. Core opens in the system browser at the entered self-hosted URL, so password managers can match that origin and one login works across Blasto apps. **Sign in with QR code** shows a Core QR challenge that Command Center Mobile can approve. The app fills in the Core URL from the Worker's sign-in redirect or `CORE_URL`. A different Core URL can be entered under **More options**. Sign-in uses an authorization code with PKCE S256 and returns to `http://127.0.0.1:<port>/auth/callback`.

`COMMAND_CENTER_SESSION` is optional with Core sign-in. After a Core sign-in, the Core token replaces both launch sessions. Tokens stay in the main process, are encrypted in the shared account store, and are renewed before they expire.

The six Blasto desktop apps share `shared-accounts.json` in the OS Blasto directory. On launch, window focus, and file changes, Command Center restores the active account without asking for the Blasto URL again. The top-right account menu switches accounts, links a mobile device with a QR code, adds another account, signs out, and signs out of all accounts when two or more are saved.

**Sign out** removes the current account from the shared store. **Sign out of all accounts** clears the store, ends the Core session and opens the Core sign-out page to clear the browser session. A sign-out in another app takes effect here on the next window focus or shared file change, or when Core refuses the next token renewal.

Core needs a public client named `command-center-desktop` for the `command_center` app, with the redirect URI `http://127.0.0.1:*/auth/callback`. The Worker must accept that client ID in `SSO_CLIENT_ID`. Set `BLASTO_CORE_CLIENT_ID` in the launching environment to use another ID.

## Approvals and emergency stop

Approvals and emergency stop live in Blasto Core. Command Center opens the configured Core dashboard in the system browser. Set `CORE_URL` to the HTTPS Core origin. Command Center falls back to `BLASTO_CORE_URL` when `CORE_URL` is unset or empty. After a Core sign-in, the app uses the Core origin from that session.

If a Worker write needs approval, Command Center shows a short message and the same Core link. Tokens stay in the main process.

## Language, theme and help

Command Center uses Spanish when the OS locale starts with `es` and English otherwise. Selecting a language saves your preference and overrides the OS default.

Appearance uses `theme_preference`: `system` (default, follows the operating system), `light` (06 Iridescent Horizon) or `dark` (03 Dusk Atelier). Open **Settings** for the System / Light / Dark control. The choice is cached on this device so the window does not flash the wrong theme at launch. After a signed-in session, Command Center reads and writes the same preference on the Blasto Core profile through the Worker. If Core does not confirm the write, the device cache keeps the choice.

Press Command or Control with Shift and Space to focus the Chief of Staff. Press Alt+A to review a pending approval. The frozen help pages are available in [English](docs/en.md) and [Spanish](docs/es.md). Chief of Staff replies, conversation history and Help render Markdown after raw HTML is escaped. Links open only for `http`, `https` and `mailto`.

## Development

Use Node 22 from the repository root. These checks run without installing dependencies.

```sh
node scripts/validate-repo.mjs
node --test test/*.test.js
find src test scripts -type f \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;
```

GitHub Actions checks the specs, installs dependencies, runs the syntax checks, and runs the tests on pushes and pull requests. CI does not deploy or release the app.

The [service spec](spec/service.blastospec) records the desktop identity, upstream routes, roles, and standards. The [localization spec](spec/i18n.blastospec) points to the [English and Spanish catalogs](locales). Update the contract and service routes together when adopting an API change.

### Packages and signing

After `npm install`, `npm run build` minifies the app into `dist-app/` and packages it for the current platform in `dist/`. Packages never contain raw source, source maps, tests or specs, and the workflow checks this before uploading them. The packages are unsigned unless signing is requested. The [Desktop packages](.github/workflows/packages.yml) workflow does the same on macOS, Windows, and Linux. Pull requests that change packaging build unsigned packages and do not need signing secrets. A `v*` tag, or a manual run from `main`, always signs. It fails if a required secret or variable is missing and never ships an unsigned release artifact.

See [code signing setup](docs/CODE_SIGNING.md) for the credentials on each platform and [distribution](docs/distribution.md) for the public download path.
