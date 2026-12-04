import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const removeDirs = [
  path.join(rootDir, 'dist'),
  path.join(rootDir, 'packages', 'shared', 'dist'),
  path.join(rootDir, 'packages', 'extension', 'dist'),
  path.join(rootDir, 'packages', 'extension', 'companion'),
];

for (const dir of removeDirs) {
  fs.rmSync(dir, { recursive: true, force: true });
}

const extDir = path.join(rootDir, 'packages', 'extension');
for (const entry of fs.readdirSync(extDir, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.vsix')) {
    fs.rmSync(path.join(extDir, entry.name), { force: true });
  }
}

console.log('Cleaned build outputs, bundled companion staging dir, and stray VSIX packages.');
