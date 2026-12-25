import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bundle} from './bundle-app.mjs';

const usage = 'Usage: node scripts/build.mjs [--sign]. On Windows: --sign prepare, then --sign package.';
const publicKey = 'blasto-release-key.asc';

export const credentials = {
  darwin: ['MACOS_CERTIFICATE_P12', 'MACOS_CERTIFICATE_PASSWORD', 'APPLE_API_KEY_P8',
    'APPLE_API_KEY_ID', 'APPLE_API_ISSUER_ID', 'APPLE_TEAM_ID'],
  linux: ['LINUX_GPG_PRIVATE_KEY', 'LINUX_GPG_PASSPHRASE', 'LINUX_GPG_FINGERPRINT'],
  win32: ['AZURE_SIGNING_ENDPOINT', 'AZURE_SIGNING_ACCOUNT', 'AZURE_CERTIFICATE_PROFILE', 'AZURE_CLIENT_ID',
    'AZURE_TENANT_ID', 'AZURE_SUBSCRIPTION_ID']
};

export function parseArgs(args, platform) {
  if (args.length === 0) return {sign: false};
  if (args[0] !== '--sign') throw new Error(usage);
  if (platform === 'win32') {
    if (args.length !== 2 || !['prepare', 'package'].includes(args[1])) throw new Error(usage);
    return {sign: true, stage: args[1]};
  }
  if (args.length !== 1) throw new Error(usage);
  return {sign: true};
}

export function checkCredentials(platform, env) {
  const names = credentials[platform];
  if (!names) throw new Error('Signing is not supported on ' + platform + '.');
  if (env.GITHUB_ACTIONS === 'true') {
    const ref = env.GITHUB_REF || '';
    const tagged = /^refs\/tags\/v/.test(ref);
    if (ref !== 'refs/heads/main' && !tagged) {
      throw new Error('Signed builds run from main or a v* tag only.');
    }
  }
  const missing = names.filter(name => !env[name]?.trim());
  if (missing.length) {
    throw new Error('Signing is on, but these secrets or variables are missing: ' + missing.join(', '));
  }
  if (platform === 'linux') fingerprint(env);
  if (platform === 'darwin') {
    if (!/^[A-Z0-9]{10}$/.test(env.APPLE_API_KEY_ID.trim())) {
      throw new Error('APPLE_API_KEY_ID must be the 10-character App Store Connect key ID.');
    }
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(env.APPLE_API_ISSUER_ID.trim())) {
      throw new Error('APPLE_API_ISSUER_ID must be a GUID.');
    }
    if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID.trim())) {
      throw new Error('APPLE_TEAM_ID must be the 10-character Apple Team ID.');
    }
    if (!/BEGIN (PRIVATE KEY|EC PRIVATE KEY)/.test(env.APPLE_API_KEY_P8)) {
      throw new Error('APPLE_API_KEY_P8 must be the App Store Connect API key in PEM form.');
    }
  }
  if (platform === 'win32') {
    if (!/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/.test(env.AZURE_SIGNING_ENDPOINT)) {
      throw new Error('AZURE_SIGNING_ENDPOINT must be the HTTPS endpoint of the signing account.');
    }
    for (const name of ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'AZURE_SUBSCRIPTION_ID']) {
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(env[name])) throw new Error(name + ' must be a GUID.');
    }
  }
}

function fingerprint(env) {
  const value = env.LINUX_GPG_FINGERPRINT.replace(/\s/g, '').toUpperCase();
  if (!/^([0-9A-F]{40}|[0-9A-F]{64})$/.test(value)) {
    throw new Error('LINUX_GPG_FINGERPRINT must be the full fingerprint of the primary key.');
  }
  return value;
}

// Keep signing credentials away from every child process that does not use them.
export function withoutCredentials(env) {
  const signing = new Set([...Object.values(credentials).flat(), 'AZURE_SIGNER_NAME']);
  return Object.fromEntries(Object.entries(env)
    .filter(([name]) => !signing.has(name) && !/^(WIN_)?CSC_|^APPLE_|^MAC_|^MACOS_|^LINUX_GPG_|^AZURE_/.test(name)));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {encoding: 'utf8', ...options});
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error([command + ' failed with status ' + result.status, result.stderr].filter(Boolean).join('\n'));
  }
  return result;
}

function electronBuilder(args, env) {
  const cli = fileURLToPath(new URL('../node_modules/electron-builder/cli.js', import.meta.url));
  if (!existsSync(cli)) throw new Error('Run npm install before building.');
  run(process.execPath, [cli, '--publish', 'never', ...args], {env, stdio: 'inherit'});
}

export function signLinux(dist, env) {
  const key = fingerprint(env);
  const files = readdirSync(dist).filter(name => /\.(AppImage|deb)$/.test(name)).sort();
  for (const extension of ['.AppImage', '.deb']) {
    if (!files.some(name => name.endsWith(extension))) throw new Error('No ' + extension + ' package to sign.');
  }
  const home = mkdtempSync(join(tmpdir(), 'cc-gpg-'));
  const gpgEnv = {...withoutCredentials(env), GNUPGHOME: home};
  const gpg = (args, input) => run('gpg', ['--batch', '--yes', ...args], {cwd: dist, env: gpgEnv, input});
  const sign = name => {
    gpg(['--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--local-user', key, '--armor',
      '--output', name + '.asc', '--detach-sign', name], env.LINUX_GPG_PASSPHRASE + '\n');
    const {stdout} = gpg(['--status-fd', '1', '--verify', name + '.asc', name]);
    // The last VALIDSIG field is the primary key, even when a subkey signs.
    const valid = stdout.split('\n').find(line => line.startsWith('[GNUPG:] VALIDSIG '));
    if (valid?.trim().split(' ').at(-1) !== key) throw new Error(name + ' was not signed by the expected key.');
  };
  try {
    gpg(['--import'], env.LINUX_GPG_PRIVATE_KEY);
    files.forEach(sign);
    writeFileSync(join(dist, 'SHA256SUMS'), files.map(name =>
      createHash('sha256').update(readFileSync(join(dist, name))).digest('hex') + '  ' + name + '\n').join(''));
    sign('SHA256SUMS');
    gpg(['--armor', '--output', publicKey, '--export', key]);
    const exported = gpg(['--with-colons', '--import-options', 'show-only', '--import', publicKey]).stdout;
    const published = exported.match(/^fpr:+([0-9A-F]+):/m)?.[1];
    if (published !== key) throw new Error(publicKey + ' does not match LINUX_GPG_FINGERPRINT.');
  } finally {
    spawnSync('gpgconf', ['--kill', 'gpg-agent'], {env: gpgEnv});
    rmSync(home, {recursive: true, force: true});
  }
}

function macApps(dist) {
  return readdirSync(dist).filter(name => /^mac(-|$)/.test(name))
    .map(name => join(dist, name, 'Command Center.app')).filter(existsSync);
}

function macDisks(dist) {
  return readdirSync(dist).filter(name => name.endsWith('.dmg')).map(name => join(dist, name));
}

function notarizeFile(file, env, keyPath) {
  const submitted = run('xcrun', ['notarytool', 'submit', file, '--key', keyPath,
    '--key-id', env.APPLE_API_KEY_ID, '--issuer', env.APPLE_API_ISSUER_ID,
    '--wait', '--timeout', '30m', '--output-format', 'json']);
  let status;
  try {
    status = JSON.parse(submitted.stdout).status;
  } catch {
    throw new Error('Apple notarization of ' + file + ' did not return a status.');
  }
  if (status !== 'Accepted') throw new Error('Apple did not accept ' + file + ' for notarization.');
}

function stapleMac(dist, env, keyPath) {
  const apps = macApps(dist);
  const disks = macDisks(dist);
  if (!apps.length) throw new Error('No macOS bundle to staple.');
  if (!disks.length) throw new Error('No macOS disk image to staple.');
  for (const app of apps) run('xcrun', ['stapler', 'staple', app]);
  for (const disk of disks) {
    notarizeFile(disk, env, keyPath);
    run('xcrun', ['stapler', 'staple', disk]);
  }
}

function verifyMac(dist, env) {
  const apps = macApps(dist);
  const disks = macDisks(dist);
  if (!apps.length) throw new Error('No macOS bundle to verify.');
  if (!disks.length) throw new Error('No macOS disk image to verify.');
  const expectedTeam = env.APPLE_TEAM_ID.trim();
  for (const app of apps) {
    run('codesign', ['--verify', '--deep', '--strict', app]);
    const details = run('codesign', ['--display', '--verbose=2', app]).stderr;
    const found = details.match(/^TeamIdentifier=([A-Z0-9]{10})$/m)?.[1];
    if (!/^Authority=Developer ID Application: /m.test(details) || !found) {
      throw new Error(app + ' is not signed by a Developer ID Application certificate.');
    }
    if (found !== expectedTeam) throw new Error(app + ' was not signed by APPLE_TEAM_ID.');
    if (!/flags=.*runtime/.test(details)) throw new Error(app + ' is not signed with the hardened runtime.');
    if (!/^Timestamp=/m.test(details)) throw new Error(app + ' is not signed with a secure timestamp.');
    run('xcrun', ['stapler', 'validate', app]);
    run('spctl', ['--assess', '--type', 'execute', app]);
  }
  for (const disk of disks) {
    run('codesign', ['--verify', '--strict', disk]);
    run('xcrun', ['stapler', 'validate', disk]);
    run('spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', disk]);
  }
}

function notarizeMac(env) {
  const work = mkdtempSync(join(tmpdir(), 'cc-mac-sign-'));
  const keyPath = join(work, 'AuthKey.p8');
  const pem = env.APPLE_API_KEY_P8.endsWith('\n') ? env.APPLE_API_KEY_P8 : env.APPLE_API_KEY_P8 + '\n';
  writeFileSync(keyPath, pem, {mode: 0o600});
  return {work, keyPath};
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  process.chdir(root);
  const {env, platform} = process;
  const {sign, stage} = parseArgs(process.argv.slice(2), platform);
  const dist = join(root, 'dist');
  const clean = withoutCredentials(env);

  // The Azure action signs between the two Windows stages, so only the first one needs the settings.
  if (sign && stage !== 'package') checkCredentials(platform, env);
  if (stage !== 'package') {
    rmSync(dist, {recursive: true, force: true});
    bundle(clean);
  }

  if (!sign) {
    electronBuilder([], {...clean, CSC_IDENTITY_AUTO_DISCOVERY: 'false'});
    console.log('Built unsigned packages.');
  } else if (platform === 'darwin') {
    const {work, keyPath} = notarizeMac(env);
    try {
      electronBuilder(['-c.forceCodeSigning=true', '-c.mac.notarize=true'], {
        ...clean,
        CSC_LINK: env.MACOS_CERTIFICATE_P12,
        CSC_KEY_PASSWORD: env.MACOS_CERTIFICATE_PASSWORD,
        APPLE_API_KEY: keyPath,
        APPLE_API_KEY_ID: env.APPLE_API_KEY_ID,
        APPLE_API_ISSUER: env.APPLE_API_ISSUER_ID,
        APPLE_TEAM_ID: env.APPLE_TEAM_ID
      });
      stapleMac(dist, env, keyPath);
      verifyMac(dist, env);
      console.log('Built, signed and notarized the macOS packages.');
    } finally {
      rmSync(work, {recursive: true, force: true});
    }
  } else if (platform === 'linux') {
    electronBuilder([], clean);
    signLinux(dist, env);
    console.log('Built and signed the Linux packages.');
  } else {
    electronBuilder([
      '-c.win.signtoolOptions.sign=./scripts/windows-sign-hook.js',
      ...(stage === 'package' ? ['--prepackaged', join(dist, 'win-unpacked')] : [])
    ], {...clean, WINDOWS_SIGN_STAGE: stage});
    console.log(stage === 'prepare'
      ? 'Built the Windows executables. Sign them before packaging.'
      : 'Packaged the signed executables. Sign the installer next.');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
