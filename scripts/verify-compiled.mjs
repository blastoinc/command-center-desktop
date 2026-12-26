import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const usage = 'Usage: node scripts/verify-compiled.mjs [--dir <dist-app>] [--asar <app.asar or dist folder>]';
const main = 'dist-app/main.js';
const compiled = [main, 'dist-app/renderer/switcher.js',
  ...['command-center','core','vibe','pulse','bots','admin'].map(id=>'dist-app/renderer/repo-icons/'+id+'.svg'), 'dist-app/preload.js', 'dist-app/renderer/index.html', 'dist-app/renderer/styles.css',
  'dist-app/renderer/markdown.js', 'dist-app/renderer/panels.js', 'dist-app/renderer/app.js',
  'dist-app/renderer/theme-head.js', 'dist-app/renderer/brand/blasto-ui.css', 'dist-app/renderer/brand/blasto-ui.js'];
const assets = ['package.json', 'docs/en.md', 'docs/es.md'];
const raw = /(^|\/)(src|preview|tests?|specs?|scripts)\/|\.(test|spec)\.[^/]+$|\.([cm]?tsx?|jsx|py|map)$/i;

// Both readers return a map from slash-separated paths to file contents.
export function readFolder(folder, prefix = '') {
  const files = new Map();
  for (const entry of readdirSync(folder, {withFileTypes: true})) {
    const file = join(folder, entry.name), name = prefix + entry.name;
    if (entry.isDirectory()) for (const item of readFolder(file, name + '/')) files.set(...item);
    else if (entry.isFile()) files.set(name, readFileSync(file));
    else throw new Error(name + ' is not a regular file.');
  }
  return files;
}

// An ASAR starts with four UInt32LE values: 4, the header size, the header payload size and the JSON length.
// The JSON header follows, then the file contents at offsets relative to the end of the header.
export function readAsar(file) {
  const archive = readFileSync(file);
  if (archive.length < 16 || archive.readUInt32LE(0) !== 4) throw new Error(file + ' is not an ASAR archive.');
  const base = 8 + archive.readUInt32LE(4);
  const header = JSON.parse(archive.toString('utf8', 16, 16 + archive.readUInt32LE(12)));
  const files = new Map();
  const walk = (directory, prefix) => {
    for (const [key, entry] of Object.entries(directory.files)) {
      const name = prefix + key;
      if (entry.files) walk(entry, name + '/');
      else if (entry.unpacked) files.set(name, readFileSync(join(file + '.unpacked', name)));
      else {
        const start = base + Number(entry.offset), end = start + entry.size;
        if (!(start >= base && end <= archive.length)) throw new Error(name + ' has no valid contents in ' + file);
        files.set(name, archive.subarray(start, end));
      }
    }
  };
  walk(header, '');
  return files;
}

export function problems(files, packaged) {
  const found = [...compiled, ...(packaged ? assets : [])]
    .filter(name => !files.get(name)?.length).map(name => name + ' is missing or empty');
  for (const [name, content] of files) {
    if (raw.test(name)) found.push(name + ' is raw source');
    else if (!name.startsWith('dist-app/') && name !== 'LICENSE' && !assets.includes(name)) {
      found.push(name + ' is not an approved file');
    }
    if (content.includes('sourceMappingURL')) found.push(name + ' references a source map');
  }
  if (packaged && files.has('package.json') && JSON.parse(files.get('package.json')).main !== main) {
    found.push('package.json does not start ' + main);
  }
  return found;
}

export function findArchives(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, {withFileTypes: true}).flatMap(entry => {
    const file = join(path, entry.name);
    if (entry.isDirectory()) return findArchives(file);
    return entry.isFile() && entry.name === 'app.asar' ? [file] : [];
  });
}

function verify(label, files, packaged) {
  const found = problems(files, packaged);
  if (found.length) throw new Error([label + ' failed the compiled-only check:', ...found].join('\n  '));
  console.log('Verified ' + files.size + ' compiled-only files in ' + label);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const {values: {dir, asar}} = parseArgs({options: {dir: {type: 'string'}, asar: {type: 'string'}}});
    if (!dir && !asar) throw new Error(usage);
    if (dir) verify(dir, readFolder(dir, 'dist-app/'), false);
    if (asar) {
      const archives = findArchives(asar);
      if (!archives.length) throw new Error('No app.asar found in ' + asar);
      for (const file of archives) verify(file, readAsar(file), true);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
