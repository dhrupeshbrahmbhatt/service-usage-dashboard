// Serves dist/ locally to preview the GitHub Pages build.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT) || 4173;

express()
  .use(express.static(path.join(root, 'dist')))
  .listen(port, () => console.log(`Static preview: http://localhost:${port}`));
