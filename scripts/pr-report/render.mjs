// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Renders the pull request comment that comment.mjs posts. Everything here
// is pure: the inputs are gathered by comment.mjs. The size reports come from
// the pull request's own CI run, so they are untrusted: only numbers and
// plain chunk names make it into the comment.

export const MARKER = '<!-- cyberismo-dev-report -->';

const PLATFORMS = {
  'linux-x64': 'Linux',
  'darwin-arm64': 'macOS',
};

// A change is worth the headline when it is at least this big, both
// relatively and in bytes; sizes are exact, so this is about relevance, not
// noise.
const NOTABLE_RATIO = 0.01;
const NOTABLE_BYTES = 1000;

function bytes(n) {
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)} MB`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)} kB`;
  return `${n} B`;
}

function signed(n, format) {
  return n > 0 ? `+${format(n)}` : n < 0 ? `−${format(-n)}` : '±0';
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

function chunkName(name) {
  return /^[\w./-]{1,100}$/.test(name) ? name : undefined;
}

/** The size metrics of one report, by label. */
function metrics(reports) {
  const out = new Map();
  const linux = reports['linux-x64'];
  if (linux) {
    out.set(
      'Frontend, first load (gzip)',
      number(linux.frontend?.firstLoad?.gzip),
    );
    out.set('Frontend, all code (gzip)', number(linux.frontend?.total?.gzip));
  }
  for (const [target, platform] of Object.entries(PLATFORMS)) {
    if (reports[target]) {
      const binary = number(reports[target].binary);
      if (binary !== undefined) out.set(`Binary, ${platform}`, binary);
    }
  }
  return out;
}

function chunks(report) {
  const out = new Map();
  for (const [name, size] of Object.entries(report?.frontend?.chunks ?? {})) {
    const safe = chunkName(name);
    const n = number(size);
    if (safe && n !== undefined) out.set(safe, n);
  }
  return out;
}

function change(before, after) {
  if (before === undefined || after === undefined) return undefined;
  const delta = after - before;
  const ratio = before ? delta / before : 0;
  const notable =
    Math.abs(delta) >= NOTABLE_BYTES && Math.abs(ratio) >= NOTABLE_RATIO;
  return { delta, ratio, notable };
}

function percent(ratio) {
  const abs = Math.abs(ratio * 100);
  const sign = ratio > 0 ? '+' : ratio < 0 ? '−' : '±';
  return `${sign}${abs.toFixed(abs < 10 ? 1 : 0)}%`;
}

function describe(c) {
  return `${signed(c.delta, bytes)} (${percent(c.ratio)})`;
}

function sizeSection({ reports, baseline }) {
  const now = metrics(reports);
  if (now.size === 0) return ['### Size', '', 'No size report in this run.'];

  const before = baseline ? metrics(baseline.reports) : new Map();
  const rows = [];
  const notable = [];
  for (const [label, value] of now) {
    const c = change(before.get(label), value);
    if (c?.notable) {
      notable.push(`${c.delta > 0 ? '▲' : '▼'} ${label} **${describe(c)}**`);
    }
    rows.push(
      `| ${label} | ${before.has(label) ? bytes(before.get(label)) : '–'} | ${value === undefined ? '–' : bytes(value)} | ${c ? describe(c) : '–'} |`,
    );
  }

  let headline;
  if (!baseline) {
    headline = 'No build of the base branch to compare with.';
  } else if (notable.length === 0) {
    headline = 'No notable change.';
  } else {
    headline = notable.join(' · ');
  }

  const lines = [
    '### Size',
    '',
    headline,
    '',
    '<details><summary>Details</summary>',
    '',
  ];
  if (baseline) {
    lines.push(
      `Against ${baseline.ref} at ${baseline.sha.slice(0, 9)}${baseline.exact ? '' : ', the nearest build below the branch point'}.`,
      '',
    );
  }
  lines.push(
    `| | ${baseline ? baseline.ref : 'base'} | This pull request | Change |`,
    '|---|--:|--:|--:|',
    ...rows,
  );

  // Only when both runs measured the frontend: a missing report is not a
  // chunk that was removed or added.
  if (baseline?.reports['linux-x64'] && reports['linux-x64']) {
    const was = chunks(baseline.reports['linux-x64']);
    const is = chunks(reports['linux-x64']);
    const changed = [...new Set([...was.keys(), ...is.keys()])]
      .map((name) => ({
        name,
        delta: (is.get(name) ?? 0) - (was.get(name) ?? 0),
        state: !was.has(name) ? 'new' : !is.has(name) ? 'removed' : '',
      }))
      .filter((c) => Math.abs(c.delta) >= NOTABLE_BYTES)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 10);
    if (changed.length > 0) {
      lines.push(
        '',
        'Frontend chunks that changed the most (gzip):',
        '',
        '| Chunk | Change |',
        '|---|--:|',
        ...changed.map(
          (c) =>
            `| \`${c.name}\`${c.state ? ` (${c.state})` : ''} | ${signed(c.delta, bytes)} |`,
        ),
      );
    }
  }
  lines.push('', '</details>');
  return lines;
}

function date(iso) {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * The comment's markdown.
 * @param {object} input
 * @param {string} input.repo owner/name
 * @param {number} input.number Pull request number.
 * @param {string} input.sha The pull request's head commit.
 * @param {string} input.runUrl The Binary workflow run.
 * @param {Record<string, string>} input.builds Conclusion of each target's build job.
 * @param {Record<string, string>} input.expires When each target's binary expires (ISO).
 * @param {Record<string, object>} input.reports Size report of each target.
 * @param {{ref: string, sha: string, exact: boolean, reports: Record<string, object>}} [input.baseline]
 * @param {{login: string, bot: boolean}} input.author Who opened the pull request.
 */
export function render(input) {
  const { repo, number: pr, sha, runUrl, builds, expires, author } = input;
  const short = sha.slice(0, 9);
  const built = Object.entries(PLATFORMS).filter(
    ([target]) => builds[target] === 'success',
  );
  const status = Object.entries(PLATFORMS)
    .map(([target, platform]) => {
      const conclusion = builds[target];
      const icon = conclusion === 'success' ? '✅' : conclusion ? '❌' : '–';
      return `${platform} ${icon}`;
    })
    .join(' · ');
  const expiry = Object.values(expires).sort()[0];

  const lines = [MARKER, '### Try this pull request', ''];
  if (built.length === 0) {
    lines.push(`No build of ${short}; see [the run](${runUrl}).`);
  } else {
    // Membership is not checked: the workflow's token cannot see private
    // members of the organization.
    if (author.bot) {
      lines.push(
        `> [!WARNING]`,
        `> Opened by ${/^[\w-]+(\[bot\])?$/.test(author.login) ? `\`${author.login}\`` : 'a bot'}, a bot. Trying it runs its code on your computer; read the changes first. \`self try\` asks before installing it.`,
        '',
      );
    }
    lines.push(
      '```sh',
      `cyberismo-dev self try ${pr}`,
      '```',
      '',
      'Starts the app of this pull request on a copy of the module-test project (add `--docs` for the docs project), without switching your active build.',
    );
    lines.push(
      '',
      '<details><summary>First time with cyberismo-dev?</summary>',
      '',
      'Needs an authenticated [GitHub CLI](https://cli.github.com) (`gh auth login`). This installs `cyberismo-dev` with the newest build of `main`, then tries this pull request:',
      '',
      '```sh',
      `gh api repos/${repo}/contents/tools/cli-bin/install.sh -H 'Accept: application/vnd.github.raw' | sh && ~/.local/bin/cyberismo-dev self try ${pr}`,
      '```',
      '',
      `More in [tools/cli-bin](https://github.com/${repo}/tree/main/tools/cli-bin#readme).`,
      '',
      '</details>',
    );
  }
  lines.push(
    '',
    `Build \`pr-${pr}-${short}\` · ${status}${expiry && built.length > 0 ? ` · download expires ${date(expiry)}` : ''}`,
    '',
    ...sizeSection(input),
    '',
    `<sub>For ${short} · [Binary run](${runUrl})</sub>`,
  );
  return lines.join('\n') + '\n';
}
