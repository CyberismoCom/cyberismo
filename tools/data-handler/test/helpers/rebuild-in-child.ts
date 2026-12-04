// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Test-only: rebuilds changesets in a process of its own, so that its time
// zone and locale come from its environment, as on a server. The replay
// equivalence suite runs it with tsx. The argument is a JSON list of
// { path, base, onto }; each project is opened afresh as the changeset
// 'cs000001' and rebuilt from base onto onto. The last line printed is
// RESULT followed by JSON: the process's time zone and locale, and the
// result of each rebuild.

import { rebuild } from '../../src/api/changesets/rebuild.js';
import { SYSTEM_ACTOR } from '../../src/infra/tx/tx-record.js';
import { openChangeSetCheckout } from './change-set-checkout.js';

interface Job {
  path: string;
  base: string;
  onto: string;
}

const jobs = JSON.parse(process.argv[2]) as Job[];
const results = [];
for (const { path, base, onto } of jobs) {
  const opened = await openChangeSetCheckout(path, { actor: SYSTEM_ACTOR });
  try {
    results.push(
      await rebuild(opened.checkout, {
        base,
        onto,
        mode: 'update',
        actor: SYSTEM_ACTOR,
      }),
    );
  } finally {
    await opened.checkout.dispose();
  }
}
process.stdout.write(
  `\nRESULT${JSON.stringify({
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: new Intl.Collator().resolvedOptions().locale,
    results,
  })}\n`,
);
// The logic backend's native threads would keep the process alive.
process.exit(0);
