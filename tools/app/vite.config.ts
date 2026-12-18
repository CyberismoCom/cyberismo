// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import license from 'rollup-plugin-license';
import * as path from 'path';
// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    license({
      thirdParty: {
        output: [
          { file: path.join(__dirname, 'dist', 'THIRD-PARTY.txt') },
          {
            file: path.join(__dirname, 'dist', 'sbom.cdx.json'),
            template: (dependencies) =>
              JSON.stringify({
                bomFormat: 'CycloneDX',
                specVersion: '1.6',
                components: dependencies
                  .filter((dep) => dep.name && dep.version)
                  .map((dep) => ({
                    type: 'library',
                    name: dep.name,
                    version: dep.version,
                    purl: `pkg:npm/${dep.name!.replace(/^@/, '%40')}@${dep.version}`,
                  })),
              }),
          },
        ],
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any,
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
    // CodeMirror validates extensions by class/facet identity, so it breaks
    // (silently — e.g. closeBrackets stops working) if more than one copy of
    // these packages ends up in the bundle. A dependency bump can fork them
    // into two versions; force a single copy here so it can't.
    dedupe: [
      '@codemirror/state',
      '@codemirror/view',
      '@codemirror/language',
      'style-mod',
    ],
  },
  // sqlite-wasm finds its .wasm file next to its own module, which
  // Vite's dependency bundling in development would move.
  optimizeDeps: {
    exclude: ['@sqlite.org/sqlite-wasm'],
  },
  server: {
    host: process.env.VITE_HOST === 'true' ? true : undefined,
    proxy:
      process.env.VITE_CYBERISMO_EXPORT === 'true'
        ? undefined
        : {
            '/api': 'http://localhost:3000',
          },
  },
  test: {
    include: ['__tests__/**/*.test.ts*'],
    setupFiles: './vitest-setup.ts',
    environment: 'jsdom',
    globals: true,
  },
});
