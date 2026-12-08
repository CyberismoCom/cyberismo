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

// The same code timed twice on one runner differs by 1-3%, so smaller
// changes stay out of the headline.
const NOTABLE_TIME_RATIO = 0.05;
const NOTABLE_MS = 50;
const NOTABLE_RSS_RATIO = 0.05;
const NOTABLE_RSS = 10e6;

function numbers(values) {
  return (Array.isArray(values) ? values : [])
    .map(number)
    .filter((n) => n !== undefined);
}

// Peak memory comes out at one of two levels from run to run (garbage
// collection), so its median flips between them; the lowest is stable.
function lowest(values) {
  const all = numbers(values);
  return all.length ? Math.min(...all) : undefined;
}

function median(values) {
  const sorted = (Array.isArray(values) ? values : [])
    .map(number)
    .filter((n) => n !== undefined)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function mb(n) {
  return `${Math.round(n / 1e6)} MB`;
}

function ms(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n} ms`;
}

function stepName(name) {
  return typeof name === 'string' && /^[\w ./`()-]{1,80}$/.test(name)
    ? name
    : undefined;
}

function speedSection({ perf, baseRef }) {
  if (perf?.state === 'running') {
    return [
      '### Speed',
      '',
      'Timing the CLI; this comment is updated when it finishes.',
    ];
  }
  if (perf?.state === 'failed') {
    return [
      '### Speed',
      '',
      `Timing the CLI failed; see [the run](${perf.url}).`,
    ];
  }
  const steps = (Array.isArray(perf?.data?.steps) ? perf.data.steps : [])
    .map((step) => ({
      name: stepName(step?.name),
      base: { ms: median(step?.base?.ms), rss: lowest(step?.base?.rss) },
      head: { ms: median(step?.head?.ms), rss: lowest(step?.head?.rss) },
    }))
    .filter(
      (step) =>
        step.name && step.base.ms !== undefined && step.head.ms !== undefined,
    );
  if (steps.length === 0) {
    return ['### Speed', '', 'No timings for this commit.'];
  }

  const notable = [];
  const rows = steps.map(({ name, base, head }) => {
    const dt = head.ms - base.ms;
    const rt = base.ms ? dt / base.ms : 0;
    if (Math.abs(dt) >= NOTABLE_MS && Math.abs(rt) >= NOTABLE_TIME_RATIO) {
      notable.push(
        `${dt > 0 ? '▲' : '▼'} ${name} **${signed(dt, ms)} (${percent(rt)})**`,
      );
    }
    let memory = '–';
    if (base.rss && head.rss) {
      const dm = head.rss - base.rss;
      const rm = dm / base.rss;
      memory = `${mb(base.rss)} → ${mb(head.rss)}`;
      if (Math.abs(dm) >= NOTABLE_RSS && Math.abs(rm) >= NOTABLE_RSS_RATIO) {
        notable.push(
          `${dm > 0 ? '▲' : '▼'} ${name} memory **${signed(dm, mb)} (${percent(rm)})**`,
        );
      }
    }
    return `| ${name} | ${ms(base.ms)} | ${ms(head.ms)} | ${signed(dt, ms)} (${percent(rt)}) | ${memory} |`;
  });

  const runs = number(perf.data.runs);
  return [
    '### Speed',
    '',
    notable.length ? notable.join(' · ') : 'No notable change.',
    '',
    '<details><summary>Details</summary>',
    '',
    `Against the ${baseRef} commit this branches off, on the docs project: median time and lowest peak memory of ${runs ?? 'several'} runs ([run](${perf.url})).`,
    '',
    `| Command | ${baseRef} | This pull request | Change | Peak memory |`,
    '|---|--:|--:|--:|--:|',
    ...rows,
    '',
    '</details>',
  ];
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
 * @param {Record<string, string>} input.builds Conclusion of each target's build job, or `pending`.
 * @param {Record<string, string>} input.expires When each target's binary expires (ISO).
 * @param {Record<string, object>} input.reports Size report of each target.
 * @param {{ref: string, sha: string, exact: boolean, reports: Record<string, object>}} [input.baseline]
 * @param {{login: string, bot: boolean}} input.author Who opened the pull request.
 * @param {string} input.baseRef The branch the pull request goes into.
 * @param {{state: 'running' | 'failed' | 'done', url: string, data?: object}} [input.perf]
 *   The Performance run for the commit, and its timings from perf.mjs.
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
      const icon =
        conclusion === 'success'
          ? '✅'
          : conclusion === 'pending'
            ? '⏳'
            : conclusion
              ? '❌'
              : '–';
      return `${platform} ${icon}`;
    })
    .join(' · ');
  const expiry = Object.values(expires).sort()[0];

  const lines = [MARKER, '### Try this pull request', ''];
  if (built.length === 0) {
    lines.push(
      Object.values(builds).includes('pending')
        ? `Building ${short}; this comment is updated when it finishes.`
        : `No build of ${short}; see [the run](${runUrl}).`,
    );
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
    ...speedSection(input),
    '',
    `<sub>For ${short} · [Binary run](${runUrl})</sub>`,
  );
  return lines.join('\n') + '\n';
}
