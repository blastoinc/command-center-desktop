# Distribute signed installers

This repository is private, so customers cannot open its GitHub Releases. Keep those releases as the internal record of what was built, signed and approved. Never put a GitHub token in a public link or in the app.

Customers download from a public Cloudflare R2 bucket. [blasto.dev/download](https://blasto.dev/download/) links to it.

| Part | Value |
| --- | --- |
| Bucket | `blasto-downloads`, used only for public files |
| Address | `https://downloads.blasto.dev`, connected as the bucket's custom domain |
| Current version | `/command-center-desktop/latest/` with `Command-Center-mac-arm64.dmg`, `Command-Center-windows-x64.exe`, `Command-Center-linux-x64.AppImage`, `Command-Center-linux-x64.deb` |
| Every version | `/command-center-desktop/v1.0.0/Command-Center-1.0.0-mac-arm64.dmg` and so on, with `SHA256SUMS` and the signatures |

The names under `latest/` stay the same for every version, so a new version needs no website change. Never rename them.

### Set up once

Create an R2 account token with **Object Read & Write** for the `blasto-downloads` bucket only. Store its two values in this repository as the secrets `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. The Linux signing secrets must be set too.

### Create the draft

1. Run **Actions > Desktop packages** on `main`. Every platform must finish signed.
2. Run **Actions > Draft release** on `main` with the number at the end of that run's address. It checks the Linux signatures, writes and signs `SHA256SUMS` for every file, and saves a draft release. It refuses unsigned runs and versions that already have a release.
3. Install and test the packages from the draft, then publish the draft in GitHub. This is the approval.

### Publish a version

Run **Actions > Publish download** on `main` and enter the version, such as `1.0.0`. The workflow:

1. Downloads the files of the published release. It refuses a draft.
2. Checks the signature of `SHA256SUMS` against `LINUX_GPG_FINGERPRINT` and every file against `SHA256SUMS`.
3. Uploads the version to its own folder. A published version is never replaced with other files.
4. Points the names under `latest/` to this version, checks that the public address serves them, and leaves `SHA256SUMS` next to them.

To go back, run the workflow again with the earlier version. Correct a faulty release with a higher version. To withdraw a version, go back first, then delete its folder and purge it from the Cloudflare cache.

The app does not update itself. `.blockmap` and `latest*.yml` files are not uploaded.

The Mac package runs on Apple silicon only.

## Verify a download

**macOS.** Opening the app checks it automatically. To check by hand after copying it to Applications:

```sh
spctl --assess --type execute --verbose "/Applications/Command Center.app"
```

The result should say `accepted` and `source=Notarized Developer ID`.

**Windows.** Open the installer's **Properties → Digital Signatures**, or run this in PowerShell. The status should be `Valid` and the publisher should match the name on blasto.dev.

```powershell
Get-AuthenticodeSignature ".\Command-Center-1.0.0-win-x64.exe" | Format-List Status, SignerCertificate
```

**Linux.** Download the package, its `.asc` file and `blasto-release-key.asc`.

```sh
gpg --show-keys --with-fingerprint blasto-release-key.asc
gpg --import blasto-release-key.asc
gpg --verify Command-Center-1.0.0-linux-amd64.deb.asc Command-Center-1.0.0-linux-amd64.deb
gpg --verify SHA256SUMS.asc SHA256SUMS
```

Compare the fingerprint with the one on blasto.dev before importing. The last command should report a good signature. GPG also warns that the key is not certified, which is expected.
