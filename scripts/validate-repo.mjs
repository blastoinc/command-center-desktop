import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const banned = ['blasto' + '333', 'fore' + 'man'];
const ignored = new Set(['.git', 'node_modules', 'build', 'dist', 'dist-app', 'out', 'coverage']);
const jargon = /\b(tenant|scope|lease|circuit breaker|dry run|blast radius|backpressure|RBAC|RPC)\b/i;

function checkPaths(file, source) {
  const paths = source.replace(/\\+/g, '/');
  assert(!paths.includes('..' + '/shared'), file + ' references the old shared folder');
  for (const [ref] of paths.matchAll(/(?:[\w.-]+\/)*\.\.(?:\/[\w.-]*)+/g)) {
    const target = relative('.', resolve(dirname(file), ref));
    assert(target !== '..' && !target.startsWith('..' + sep), file + ' escapes the repository via ' + ref);
  }
}

function scan(directory) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    if (ignored.has(entry.name)) continue;
    const file = join(directory, entry.name);
    assert(!entry.isSymbolicLink(), file + ' must be self-contained');
    if (entry.isDirectory()) {
      scan(file);
      continue;
    }
    const source = read(file);
    if (/\.(json|blastospec)$/.test(file)) JSON.parse(source);
    if (source.includes('\0')) continue;
    checkPaths(file, source);
    const vendored = file.replace(/\\/g, '/').startsWith('src/renderer/brand/');
    if (!vendored) assert(!source.includes('\u2014'), file + ' contains an em dash');
    assert(!banned.some(name => source.toLowerCase().includes(name)), file + ' contains retired branding');
    assert(!source.toLowerCase().includes('blasto' + 'clean'), file + ' contains a retired product name');
    // The workflow title identifies the CI job group, not a product.
    const content = file === '.github/workflows/ci.yml'
      ? source.replace(/^name: Command Center\sDesktop$/m, '') : source;
    assert(!/Command Center (Desktop|App|iOS|Android|CarPlay)\b|Blasto\s+Command Center\b/i.test(content),
      file + ' contains an unofficial product name');
  }
}
scan('.');

const service = json('spec/service.blastospec');
const i18n = json('spec/i18n.blastospec');
const repository = 'blastoinc/command-center-desktop';
assert.equal(service.schema, 'blasto.service.v5');
assert.equal(service.version, 5);
assert.equal(service.repository, repository);
assert.equal(service.id, 'command-center-desktop');
assert.equal(service.surface, 'desktop');
assert.equal(service.name, 'Command Center');
assert.equal(service.surfaces.desktop.name, service.name);
assert.equal(service.surfaces.mobile.name, 'Command Center Mobile');
assert.equal(service.surfaces.web.name, 'Command Center Web');
assert.equal(json('package.json').productName, service.name);
assert(read('src/renderer/index.html').includes('<title>Command Center</title>'));
assert.match(read('src/renderer/index.html'), /data-module="command-center"/);
assert.match(read('src/renderer/index.html'), /theme-head\.js/);
assert.equal(service.theme.setting, 'theme_preference');
assert.deepEqual(service.theme.values, ['system', 'light', 'dark']);
assert.equal(service.theme.default, 'system');
assert.equal(service.theme.light, '06 Iridescent Horizon');
assert.equal(service.theme.dark, '03 Dusk Atelier');
assert(service.routes.includes('GET /api/profile/theme'));
assert(service.routes.includes('PUT /api/profile/theme'));
assert.match(read('src/renderer/brand/blasto-ui.css'), /#F8F7FC/);
assert.match(read('src/renderer/brand/blasto-ui.css'), /#141318/);
assert.match(read('src/renderer/brand/blasto-ui.css'), /#7C3AED/);
assert.match(read('src/renderer/brand/blasto-ui.css'), /#FF785A/);
assert.match(read('electron-builder.yml'), /^productName: Command Center$/m);
assert.equal(service.ai.model_id, 'astra-6.3-ultra');
assert.equal(service.ai.fallback, false);
assert.deepEqual(service.rbac.roles.toSorted(), ['admin', 'operator', 'owner', 'store_manager', 'team_lead', 'viewer']);
assert.deepEqual(service.rbac.permissions.toSorted(), [
  'attention:act', 'attention:read', 'audit:read', 'bots:approve', 'bots:direct', 'bots:pause', 'bots:read',
  'chief_of_staff:tier0', 'chief_of_staff:tier1', 'chief_of_staff:tier2', 'entitlements:read', 'rbac:manage',
  'standards:author', 'standards:exception', 'standards:publish', 'standards:read', 'standards:remediate',
  'standards:rollback'
]);
assert.deepEqual(service.standards.scope, ['global', 'store', 'team', 'region', 'environment', 'tenant_group']);
assert.deepEqual(service.standards.severity, ['info', 'warn', 'error', 'critical']);
assert.deepEqual(service.standards.enforcement_mode, ['advisory', 'warn', 'enforce']);
assert.deepEqual(service.standards.operators, ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains', 'regex', 'exists', 'range']);
assert.deepEqual(service.standards.groups, ['all', 'any', 'not']);

assert.equal(service.api.repository, 'blastoinc/command-center');
assert.equal(service.api.version, 'v1');
assert.equal(service.api.contract, 'contracts/api-v1.json');
const contract = json(service.api.contract);
assert.equal(contract.version, 'v1');
assert.equal(contract.repository, service.api.repository);
assert.deepEqual(contract.requiredHeaders, {
  Authorization: 'Bearer {session}', 'X-Surface': 'desktop', 'Accept-Language': '{locale}'
});
assert.deepEqual(contract.sse, {path: '/api/sync/stream', contentType: 'text/event-stream'});
assert.deepEqual(contract.routes, service.routes);
assert.deepEqual(contract.trust_guardrails, service.trust_guardrails);
assert.deepEqual(contract.switcher, service.switcher);
assert.deepEqual(contract.sso, service.sso);
assert.equal(contract.sso.codeChallengeMethod, 'S256');
assert.equal(contract.sso.surface, service.surface);
assert.equal(contract.sso.redirectUri, 'http://127.0.0.1:{port}/auth/callback');
assert.equal(service.trust_guardrails.repository, 'blastoinc/core');
assert.equal(service.trust_guardrails.optional, true);
assert.equal(service.trust_guardrails.screen, 'Approvals and emergency stop');
assert.equal(new Set(service.routes).size, service.routes.length);
for (const route of service.routes) assert.match(route, /^(GET|PATCH|POST|PUT) \/api\/[\w:/-]+$/);
for (const path of ['home', 'health', 'capabilities', 'rbac/me', 'bots', 'standards', 'audit', 'sync/stream', 'attention', 'entitlements', 'app-switcher']) {
  assert(service.routes.includes(['GET', '/api/' + path].join(' ')), path);
}
assert(service.routes.includes('POST ' + service.ai.gateway));

assert.equal(i18n.schema, 'blasto.i18n.v5');
assert.equal(i18n.version, 5);
assert.equal(i18n.repository, repository);
assert.equal(i18n.keyParity, true);
assert.equal(i18n.placeholderParity, true);
assert.deepEqual(i18n.locales, ['en-US', 'es-ES']);
assert.equal(i18n.defaultLocale, 'en-US');
assert.equal(i18n.register['es-ES'], 'usted');
assert.deepEqual(i18n.catalogs, ['locales']);

const en = json('locales/en.json');
const es = json('locales/es.json');
const placeholders = value => [...value.matchAll(/\{+\s*([A-Za-z_]\w*)\s*[,}]|%\d*\$?[sdif]/g)]
  .map(match => match[1] || match[0]).sort();
const keys = Object.keys(en).sort();
assert(keys.length > 0);
assert.deepEqual(keys, Object.keys(es).sort());
for (const key of keys) {
  for (const value of [en[key], es[key]]) assert(typeof value === 'string' && value.trim(), key);
  assert.deepEqual(placeholders(en[key]), placeholders(es[key]), key);
  assert(!/(?<!\p{L})(tú|tu|tus|haz|puedes|tienes|elige|revisa)(?!\p{L})/iu.test(es[key]), key);
  assert(!jargon.test(en[key]), key + ' uses developer jargon');
}
for (const file of ['docs/en.md', 'docs/es.md', 'README.md']) {
  assert(!jargon.test(read(file).replace(/CORE_URL|BLASTO_CORE_URL|COMMAND_CENTER_URL|COMMAND_CENTER_SESSION/g, '')),
    file + ' uses developer jargon');
}
console.log('Validated BlastoSpec v5, API v1, product names, paths, JSON and', keys.length, 'EN/ES keys.');
