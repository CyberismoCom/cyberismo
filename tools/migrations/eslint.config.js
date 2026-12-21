// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { nodeConfig } from '../../eslint.config.js';

export default [
  ...nodeConfig,
  {
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // Migrations log through @cyberismo/node-common/log; stdout belongs to the
  // host (see tools/node-common/ARCHITECTURE.md).
  { files: ['src/**/*.ts'], rules: { 'no-console': 'error' } },
];
