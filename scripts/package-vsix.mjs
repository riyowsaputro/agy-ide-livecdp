import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'packages', 'extension');
const extPkg = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));

const distDir = path.join(rootDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });

// Remove any stray .vsix files left inside packages/extension/
for (const entry of fs.readdirSync(extDir, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.vsix')) {
    fs.rmSync(path.join(extDir, entry.name), { force: true });
  }
}

const outPath = path.join(distDir, `${extPkg.name}-${extPkg.version}.vsix`);
const require = createRequire(import.meta.url);
const vscePkgDir = path.dirname(require.resolve('@vscode/vsce/package.json'));
const vsceBin = path.join(vscePkgDir, 'vsce');

const result = spawnSync(
  process.execPath,
  [vsceBin, 'package', '--no-dependencies', '-o', outPath],
  { cwd: extDir, stdio: 'inherit' },
);

if (result.error) {
  throw result.error;
}
if (typeof result.status === 'number' && result.status !== 0) {
  process.exit(result.status);
}

console.log(`Packaged VSIX -> ${outPath}`);
