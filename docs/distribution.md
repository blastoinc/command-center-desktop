# Distribute signed installers

The published GitHub Release is the download. Nothing is copied to another host.

| Part | Address |
| --- | --- |
| Current version | `https://github.com/blastoinc/command-center-desktop/releases/latest/download/` followed by `Command-Center-mac-arm64.dmg`, `Command-Center-windows-x64.exe`, `Command-Center-linux-x64.AppImage` or `Command-Center-linux-x64.deb` |
| Every version | `https://github.com/blastoinc/command-center-desktop/releases/download/v1.0.0/Command-Center-1.0.0-mac-arm64.dmg` and so on, with `SHA256SUMS` and the signatures |

Every release also holds its packages under the names without a version. [blasto.dev/download](https://blasto.dev/download/) links to them, so a new version needs no website change. Never rename them.

These links work only while this repository is public. Never put a GitHub token in a public link or in the app.

### Create the draft

1. Run **Actions > Desktop packages** on `main`. Every platform must finish signed.
2. Run **Actions > Draft release** on `main` with the number at the end of that run's address. It checks the Linux signatures, writes and signs `SHA256SUMS` for every file, and saves a draft release. It also adds a copy of each package under the name of its [download link](#distribute-signed-installers), so the signature covers the copies. It refuses unsigned runs and versions that already have a release.
3. Install and test the packages from the draft. Then run **Publish download**. Do not publish the draft by hand, because that workflow checks it first.

### Publish a version

Run **Actions > Publish download** on `main` and enter the version, such as `1.0.0`. The workflow:

1. Stops with a message while the repository is private. Nothing changes.
2. Checks the signature of `SHA256SUMS` against `LINUX_GPG_FINGERPRINT`, every file against `SHA256SUMS`, and the copies for the download links.
3. Publishes the draft and marks it as the latest release. This creates the version tag on the commit that was built.
4. Downloads from the public links without signing in and compares the result with the release.

A draft that was signed without the copies is refused, because adding a file would need a new signature. Release a new version instead. Never change the files of a signed release.

To go back, run the workflow again with the earlier version. It becomes the latest release again. Correct a faulty release with a higher version. To withdraw a version, go back first, then delete its release.

The app does not update itself. People get a new version from the download page.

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
