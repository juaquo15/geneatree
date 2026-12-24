import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

/** Escribe sw.js con la lista de archivos del build y una versión que cambia con su contenido. */
function serviceWorker(): Plugin {
  return {
    name: 'geneatree-sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const hash = createHash('sha256');
      const files = ['/'];
      for (const [name, item] of Object.entries(bundle).sort(([a], [b]) => (a < b ? -1 : 1))) {
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
        if (name !== 'index.html') files.push(`/${name}`);
      }
      for (const entry of readdirSync('public', { withFileTypes: true }).filter((e) => !e.name.startsWith('_'))) {
        // Las carpetas son páginas (guia/index.html se sirve como /guia/).
        const path = entry.isDirectory() ? `${entry.name}/index.html` : entry.name;
        hash.update(path).update(readFileSync(`public/${path}`));
        files.push(`/${path.replace(/index\.html$/, '')}`);
      }
      const template = readFileSync('src/sw.js', 'utf8');
      hash.update(template);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template.replace('= __FILES__', `= ${JSON.stringify(files)}`).replace("geneatree-__VERSION__'", `geneatree-${hash.digest('hex').slice(0, 12)}'`),
      });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), serviceWorker()],
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
