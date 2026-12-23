import {execFileSync} from 'node:child_process';
import {copyFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// Source maps are off unless esbuild is asked for them.
function esbuild(args, env) {
  execFileSync('npx', ['--yes', 'esbuild@0.25.12', ...args, '--minify', '--legal-comments=none', '--log-level=warning'],
    // Windows can only start npx through a shell. Every argument is a fixed string without spaces.
    {cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32'});
}

export function bundle(env = process.env) {
  rmSync(join(root, 'dist-app'), {recursive: true, force: true});
  const node = ['--bundle', '--platform=node', '--format=cjs', '--target=node22', '--external:electron'];
  esbuild(['src/packaged.js', ...node, '--outfile=dist-app/main.js'], env);
  esbuild(['src/preload.js', ...node, '--outfile=dist-app/preload.js'], env);
  // The page loads these as classic scripts that share globals, so minify each one without bundling.
  esbuild(['src/renderer/trust.js', 'src/renderer/panels.js', 'src/renderer/app.js', 'src/renderer/styles.css',
    '--outdir=dist-app/renderer'], env);
  copyFileSync(join(root, 'src/renderer/index.html'), join(root, 'dist-app/renderer/index.html'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  bundle();
  console.log('Bundled the app into dist-app.');
}
