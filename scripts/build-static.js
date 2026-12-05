// Builds a static copy of the dashboard into dist/ for GitHub Pages.
// The page switches to "static" mode and runs the same cleaning and metrics
// modules (src/core) in the browser against the raw data file.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

cpSync(path.join(root, 'public'), dist, { recursive: true });
cpSync(path.join(root, 'src', 'core'), path.join(dist, 'core'), { recursive: true });
mkdirSync(path.join(dist, 'data'));
cpSync(path.join(root, 'data', 'service-usage.json'), path.join(dist, 'data', 'service-usage.json'));

const indexPath = path.join(dist, 'index.html');
const html = readFileSync(indexPath, 'utf8');
const marker = '<meta name="data-mode" content="api">';
if (!html.includes(marker)) throw new Error('data-mode meta tag not found in public/index.html');
writeFileSync(indexPath, html.replace(marker, '<meta name="data-mode" content="static">'));
writeFileSync(path.join(dist, '.nojekyll'), '');

console.log(`Static site written to ${path.relative(root, dist)}/`);
