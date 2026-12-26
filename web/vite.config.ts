import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Writes the list of shell files and a build id into dist/sw.js. The id changes
 * whenever any shell file does, which is what makes the browser detect an update.
 */
function serviceWorkerShell(): Plugin {
  let outDir = 'dist';
  return {
    name: 'sw-shell',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const assets = readdirSync(join(outDir, 'assets')).sort().map((name) => `/assets/${name}`);
      const shell = ['/', '/theme.js', '/manifest.webmanifest', '/icons/icon-192.png', ...assets];
      const hash = createHash('sha256').update(readFileSync(join(outDir, 'index.html')));
      for (const path of shell.slice(1)) hash.update(path).update(readFileSync(join(outDir, path)));
      const file = join(outDir, 'sw.js');
      const source = readFileSync(file, 'utf8');
      const result = source
        .replace("'__BUILD__'", JSON.stringify(hash.digest('hex').slice(0, 12)))
        .replace("['__SHELL__']", JSON.stringify(shell));
      if (result.includes('__BUILD__') || result.includes('__SHELL__')) throw new Error('sw.js: placeholders not replaced');
      writeFileSync(file, result);
    },
  };
}

const backend = process.env.PRC_BACKEND ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react(), serviceWorkerShell()],
  server: {
    proxy: {
      '/api': { target: backend },
      '/ws': { target: backend, ws: true },
    },
  },
  build: { assetsInlineLimit: 0, chunkSizeWarningLimit: 900 },
  test: { environment: 'node', include: ['tests/**/*.test.{ts,tsx}'] },
});
