import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sharedEntry = path.join(__dirname, '..', 'shared', 'src', 'index.ts');
const companionSrcDir = path.join(__dirname, '..', 'cdp-companion');
const companionOutDir = path.join(__dirname, 'companion');

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'extension.ts')],
    outfile: path.join(__dirname, 'dist', 'extension.js'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['vscode', 'node:sqlite'],
    alias: {
      '@agide-appearance/shared': sharedEntry,
    },
    sourcemap: false,
  }),
  esbuild.build({
    entryPoints: [path.join(__dirname, 'src', 'webview', 'client.ts')],
    outfile: path.join(__dirname, 'dist', 'webview.js'),
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'iife',
    sourcemap: false,
  }),
]);

fs.rmSync(companionOutDir, { recursive: true, force: true });
fs.mkdirSync(companionOutDir, { recursive: true });
fs.cpSync(
  path.join(companionSrcDir, 'package.json'),
  path.join(companionOutDir, 'package.json'),
);
fs.cpSync(
  path.join(companionSrcDir, 'src'),
  path.join(companionOutDir, 'src'),
  { recursive: true },
);
fs.cpSync(
  path.join(companionSrcDir, 'windows'),
  path.join(companionOutDir, 'windows'),
  { recursive: true },
);
