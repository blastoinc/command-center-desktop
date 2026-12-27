'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createCipheriv, createDecipheriv, randomBytes} = require('node:crypto');

const SCHEMA_VERSION = 1;
const TOKEN_FIELDS = ['accessToken', 'refreshToken', 'idToken', 'sessionCookie'];
const PREFIX = 'enc:v1:';
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

function present(value) {
  return typeof value === 'string' && value.length > 0;
}

function localHttp(url) {
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

// Bare hostnames become HTTPS. HTTP is allowed only for localhost and 127.0.0.1.
function normalizeBlastoUrl(value) {
  if (typeof value !== 'string') return;
  let text = value.trim();
  if (!text || /[\s\x00-\x1f\x7f\\]/.test(text)) return;
  // A host and port is not a URL scheme. Only values with :// already name a scheme.
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = 'https://' + text;
  let url;
  try { url = new URL(text); } catch { return; }
  if (url.username || url.password || url.search || url.hash) return;
  if (url.protocol !== 'https:' && !localHttp(url)) return;
  if (!url.hostname || url.hostname === '0.0.0.0' || url.hostname === '[::]') return;
  const pathPart = url.pathname.replace(/\/+$/, '');
  return pathPart ? url.origin + pathPart : url.origin;
}

function allowedOrigin(value) {
  const normalized = normalizeBlastoUrl(value);
  if (!normalized) return;
  try { return new URL(normalized).origin; } catch { return; }
}

function sharedDir({env = process.env, platform = process.platform, homedir = os.homedir()} = {}) {
  if (present(env.BLASTO_SHARED_ACCOUNTS_PATH)) return path.dirname(path.resolve(env.BLASTO_SHARED_ACCOUNTS_PATH));
  if (platform === 'darwin') return path.join(homedir, 'Library', 'Application Support', 'Blasto');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(homedir, 'AppData', 'Roaming'), 'Blasto');
  return path.join(env.XDG_CONFIG_HOME || path.join(homedir, '.config'), 'Blasto');
}

function accountsPath(options) {
  const env = options?.env ?? process.env;
  if (present(env.BLASTO_SHARED_ACCOUNTS_PATH)) return path.resolve(env.BLASTO_SHARED_ACCOUNTS_PATH);
  return path.join(sharedDir(options), 'shared-accounts.json');
}

function keyPath(options) {
  return path.join(path.dirname(accountsPath(options)), 'shared-accounts.key');
}

function emptyStore() {
  return {schemaVersion: SCHEMA_VERSION, activeAccountId: null, accounts: []};
}

function accountId(baseUrl, emailOrSubject) {
  return normalizeBlastoUrl(baseUrl) + '|' + emailOrSubject;
}

function encrypt(plain, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return PREFIX + iv.toString('base64') + ':' + cipher.getAuthTag().toString('base64') + ':' + ciphertext.toString('base64');
}

function decrypt(value, key) {
  if (!present(value) || !value.startsWith(PREFIX)) return value;
  const parts = value.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw Error('invalid');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'base64'));
  decipher.setAuthTag(Buffer.from(parts[1], 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64')), decipher.final()]).toString('utf8');
}

// Other Blasto apps store these times as milliseconds or as ISO text.
function millis(value) {
  return Number(value) || Date.parse(value) || 0;
}

function mapTokens(tokens, transform) {
  if (!tokens || typeof tokens !== 'object') return {accessToken: '', refreshToken: '', expiresAt: 0};
  const next = {expiresAt: millis(tokens.expiresAt)};
  for (const field of TOKEN_FIELDS) {
    if (tokens[field] != null && tokens[field] !== '') next[field] = transform(tokens[field]);
  }
  if (!('accessToken' in next)) next.accessToken = '';
  if (!('refreshToken' in next)) next.refreshToken = '';
  return next;
}

function publicAccount(account) {
  return {
    id: account.id,
    baseUrl: account.baseUrl,
    coreUrl: account.coreUrl,
    email: account.email,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    addedAt: account.addedAt,
    lastUsedAt: account.lastUsedAt
  };
}

function chmodIfNeeded(target, mode) {
  try {
    if ((fs.statSync(target).mode & 0o777) !== mode) fs.chmodSync(target, mode);
  } catch { /* Windows does not apply POSIX modes. */ }
}

function writeAtomic(file, data, mode) {
  const tmp = file + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, data, {mode});
  fs.renameSync(tmp, file);
  chmodIfNeeded(file, mode);
}

function ensureDir(directory) {
  fs.mkdirSync(directory, {recursive: true, mode: DIR_MODE});
  chmodIfNeeded(directory, DIR_MODE);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(file, fn) {
  const lock = file + '.lock';
  ensureDir(path.dirname(file));
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      try { return fn(); }
      finally {
        fs.closeSync(fd);
        try { fs.unlinkSync(lock); } catch { /* The lock is already gone. */ }
      }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.unlinkSync(lock);
      } catch { /* Another process released the lock. */ }
      if (Date.now() - started > 8000) throw Error('locked');
      sleep(20);
    }
  }
}

function loadKey(file) {
  ensureDir(path.dirname(file));
  try {
    fs.writeFileSync(file, randomBytes(32), {flag: 'wx', mode: FILE_MODE});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  // Another Blasto app that starts for the first time may have created the file but not filled it yet.
  const until = Math.min(Date.now(), fs.statSync(file).mtimeMs) + 5000;
  let key = fs.readFileSync(file);
  while (key.length < 32 && Date.now() < until) {
    sleep(20);
    key = fs.readFileSync(file);
  }
  if (key.length !== 32) throw Error('invalid');
  chmodIfNeeded(file, FILE_MODE);
  return key;
}

function readStore(file, key) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(data.accounts)) return emptyStore();
    const accounts = [];
    for (const account of data.accounts) {
      if (!present(account?.id) || !present(account.baseUrl)) continue;
      try {
        accounts.push({
          // Keep the fields that other Blasto apps save, such as the client that owns the tokens.
          ...account,
          id: account.id,
          baseUrl: account.baseUrl,
          coreUrl: account.coreUrl || '',
          email: account.email || '',
          displayName: account.displayName || '',
          avatarUrl: account.avatarUrl || '',
          tokens: mapTokens(account.tokens, value => decrypt(value, key)),
          addedAt: account.addedAt || '',
          lastUsedAt: account.lastUsedAt || ''
        });
      } catch { /* Skip an account whose tokens cannot be decrypted. */ }
    }
    const activeAccountId = accounts.some(account => account.id === data.activeAccountId) ? data.activeAccountId : null;
    return {schemaVersion: SCHEMA_VERSION, activeAccountId, accounts};
  } catch {
    return emptyStore();
  }
}

function writeStore(file, key, store) {
  ensureDir(path.dirname(file));
  const payload = {
    schemaVersion: SCHEMA_VERSION,
    activeAccountId: store.activeAccountId,
    accounts: store.accounts.map(account => ({
      ...account,
      id: account.id,
      baseUrl: account.baseUrl,
      coreUrl: account.coreUrl,
      email: account.email,
      displayName: account.displayName,
      avatarUrl: account.avatarUrl,
      tokens: mapTokens(account.tokens, value => encrypt(value, key)),
      addedAt: account.addedAt,
      lastUsedAt: account.lastUsedAt
    }))
  };
  writeAtomic(file, JSON.stringify(payload, null, 2) + '\n', FILE_MODE);
}

function mostRecent(accounts) {
  return accounts.slice().sort((a, b) => millis(b.lastUsedAt) - millis(a.lastUsedAt))[0];
}

function createSharedAccounts(options = {}) {
  const file = accountsPath(options);
  const keyFile = keyPath(options);
  const now = options.now || (() => new Date().toISOString());

  function load() {
    const key = loadKey(keyFile);
    return {key, store: fs.existsSync(file) ? readStore(file, key) : emptyStore()};
  }

  function save(store) {
    const key = loadKey(keyFile);
    writeStore(file, key, store);
    return store;
  }

  function mutate(fn) {
    return withLock(file, () => fn(load().store));
  }

  function snapshot() {
    const {store} = load();
    return {
      schemaVersion: SCHEMA_VERSION,
      activeAccountId: store.activeAccountId,
      accounts: store.accounts.map(publicAccount)
    };
  }

  function active() {
    const {store} = load();
    return store.accounts.find(account => account.id === store.activeAccountId) || mostRecent(store.accounts) || null;
  }

  function upsert(entry, {activate = true} = {}) {
    const baseUrl = normalizeBlastoUrl(entry.baseUrl);
    const identity = present(entry.email) ? entry.email : entry.subject;
    if (!baseUrl || !present(identity) || !present(entry.tokens?.accessToken)) throw Error('invalid');
    return mutate(store => {
      const id = accountId(baseUrl, identity);
      const stamp = now();
      const previous = store.accounts.find(account => account.id === id);
      const account = {
        ...previous,
        id,
        baseUrl,
        coreUrl: normalizeBlastoUrl(entry.coreUrl) || entry.coreUrl || '',
        email: entry.email || '',
        displayName: entry.displayName || '',
        avatarUrl: entry.avatarUrl || '',
        subject: present(entry.subject) ? entry.subject : (previous?.subject || ''),
        ...(present(entry.clientId) && {clientId: entry.clientId}),
        tokens: {
          accessToken: entry.tokens.accessToken,
          refreshToken: entry.tokens.refreshToken || '',
          expiresAt: Number(entry.tokens.expiresAt) || 0,
          ...(entry.tokens.idToken && {idToken: entry.tokens.idToken}),
          ...(entry.tokens.sessionCookie && {sessionCookie: entry.tokens.sessionCookie})
        },
        addedAt: previous?.addedAt || stamp,
        lastUsedAt: stamp
      };
      store.accounts = store.accounts.filter(item => item.id !== id).concat(account);
      if (activate || !store.activeAccountId) store.activeAccountId = id;
      save(store);
      return publicAccount(account);
    });
  }

  function updateTokens(id, tokens) {
    return mutate(store => {
      const account = store.accounts.find(item => item.id === id);
      if (!account) return null;
      account.tokens = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken || account.tokens.refreshToken || '',
        expiresAt: Number(tokens.expiresAt) || 0,
        ...(tokens.idToken && {idToken: tokens.idToken}),
        ...(tokens.sessionCookie && {sessionCookie: tokens.sessionCookie})
      };
      account.lastUsedAt = now();
      save(store);
      return publicAccount(account);
    });
  }

  function setActive(id) {
    return mutate(store => {
      const account = store.accounts.find(item => item.id === id);
      if (!account) return null;
      account.lastUsedAt = now();
      store.activeAccountId = id;
      save(store);
      return account;
    });
  }

  function remove(id) {
    return mutate(store => {
      store.accounts = store.accounts.filter(account => account.id !== id);
      if (store.activeAccountId === id) {
        store.activeAccountId = mostRecent(store.accounts)?.id ?? null;
      }
      save(store);
      return store.activeAccountId;
    });
  }

  function clear() {
    return mutate(() => save(emptyStore()));
  }

  function watch(onChange) {
    ensureDir(path.dirname(file));
    let timer;
    const names = new Set([path.basename(file), path.basename(keyFile)]);
    const notify = (_event, filename) => {
      if (filename && !names.has(String(filename))) return;
      clearTimeout(timer);
      timer = setTimeout(onChange, 50);
    };
    let watcher;
    try { watcher = fs.watch(path.dirname(file), notify); }
    catch { return () => {}; }
    return () => {
      clearTimeout(timer);
      watcher.close();
    };
  }

  return {
    file, keyFile, snapshot, active, upsert, updateTokens, setActive, remove, clear, watch, load
  };
}

module.exports = {
  SCHEMA_VERSION, TOKEN_FIELDS, PREFIX, normalizeBlastoUrl, allowedOrigin, sharedDir, accountsPath, keyPath,
  accountId, encrypt, decrypt, createSharedAccounts, publicAccount
};
