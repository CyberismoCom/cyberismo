// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { nodeConfig } from '../../eslint.config.js';

export default [
  ...nodeConfig,
  {
    ignores: ['vitest.config.ts'],
  },
  {
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // The MCP server's stdout carries the protocol; it logs through
  // @cyberismo/node-common/log (see tools/node-common/ARCHITECTURE.md).
  { files: ['src/**/*.ts'], rules: { 'no-console': 'error' } },
];
