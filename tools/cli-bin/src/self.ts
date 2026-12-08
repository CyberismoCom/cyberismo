// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import type { Command } from 'commander';

import installScript from '../install.sh' with { type: 'text' };

// Same layout as install.sh: one directory per build, named pr-<number>-<commit>
// or main-<commit>.
const versionsDir = join(
  process.env.CYBERISMO_DEV_HOME ?? join(homedir(), '.cyberismo-dev'),
  'versions',
);

function installedBuilds(): string[] {
  if (!existsSync(versionsDir)) return [];
  return readdirSync(versionsDir)
    .filter((name) => /^(pr-\d+|main)-/.test(name))
    .sort();
}

/** The builds of a pull request number, or of `main`, the most recently
 * downloaded or tried last. A name ends in a commit, which says nothing of
 * which build is newer, so the order is that of the binaries' modification
 * times: install.sh touches a binary when it reuses the build. */
function buildsOf(target: string): string[] {
  const prefix = target === 'main' ? 'main-' : `pr-${target}-`;
  const mtime = (build: string) =>
    statSync(join(versionsDir, build, 'cyberismo-dev'), {
      throwIfNoEntry: false,
    })?.mtimeMs ?? 0;
  return installedBuilds()
    .filter((name) => name.startsWith(prefix))
    .map((name) => ({ name, time: mtime(name) }))
    .sort((a, b) => a.time - b.time)
    .map(({ name }) => name);
}

// The sample projects embedded by gen-assets.ts, in the order `self sample`
// tries them: module-test is small and opens fast; docs is the fallback.
const samples = ['module-test', 'docs'];

/** The environment for running another build: main.ts pointed these at
 * this build's assets; without them the other build extracts and serves its
 * own. */
function otherBuildEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.CYBERISMO_STATIC_DIR;
  delete env.CYBERISMO_PUBLIC_DIR;
  return env;
}

function removeBuilds(builds: string[]) {
  for (const build of builds) {
    rmSync(join(versionsDir, build), { recursive: true, force: true });
    console.log(`removed ${build}`);
  }
}

/**
 * Adds the `self` commands, which manage the installed pull request builds.
 * @param program The CLI program to extend.
 * @param buildId Identifier of the running build.
 * @param samplesDir Directory of the extracted sample projects.
 */
export function registerSelf(
  program: Command,
  buildId: string,
  samplesDir: string,
) {
  // The directory this binary runs from; it is the active build.
  const buildDir = dirname(realpathSync(process.execPath));
  const active = basename(buildDir);

  const yesEnv = (options: { yes?: boolean }) =>
    options.yes ? { CYBERISMO_DEV_YES: '1' } : {};

  const self = program
    .command('self')
    .description(`Manage this cyberismo-dev installation (build ${buildId})`);

  self
    .command('install')
    .description(
      'Switch to the CI build of a pull request or of main, downloading it if needed. Needs the GitHub CLI (gh).',
    )
    .argument('[target]', 'Pull request number, or main', 'main')
    .option(
      '-y, --yes',
      'Install a pull request of a bot or of someone without access to the repository without asking',
    )
    .action((target: string, options: { yes?: boolean }) => {
      const result = spawnSync('sh', ['-s', '--', target], {
        input: installScript,
        stdio: ['pipe', 'inherit', 'inherit'],
        env: { ...process.env, ...yesEnv(options) },
      });
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    });

  self
    .command('run')
    .description(
      'Run a downloaded build once without making it active, e.g. `self run 1234 -- app --port 3001`',
    )
    .argument('<target>', 'Pull request number, or main')
    .argument('[args...]', 'Arguments for that build; put them after --')
    .action((target: string, args: string[]) => {
      const build = buildsOf(target).at(-1);
      if (!build) {
        program.error(
          `no build of ${target} is downloaded; get it with: cyberismo-dev self install ${target}`,
        );
      }
      const result = spawnSync(
        join(versionsDir, build, 'cyberismo-dev'),
        args,
        { stdio: 'inherit', env: otherBuildEnv() },
      );
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    });

  self
    .command('try')
    .description(
      'Start the app of a pull request or of main on a sample project, without switching to that build. Downloads it if needed; needs the GitHub CLI (gh).',
    )
    .argument('[target]', 'Pull request number, or main', 'main')
    .option('--docs', 'Open the docs project instead of module-test')
    .option('--fresh', 'Start from a new copy of the project')
    .option(
      '-y, --yes',
      'Install a pull request of a bot or of someone without access to the repository without asking',
    )
    .action(
      (
        target: string,
        options: { docs?: boolean; fresh?: boolean; yes?: boolean },
      ) => {
        const tmp = mkdtempSync(join(tmpdir(), 'cyberismo-dev-'));
        const buildFile = join(tmp, 'build');
        let build: string;
        try {
          const result = spawnSync('sh', ['-s', '--', target], {
            input: installScript,
            stdio: ['pipe', 'inherit', 'inherit'],
            env: {
              ...process.env,
              ...yesEnv(options),
              CYBERISMO_DEV_NO_SWITCH: '1',
              CYBERISMO_DEV_BUILD_FILE: buildFile,
            },
          });
          if (result.error) throw result.error;
          if (result.status !== 0 || !existsSync(buildFile)) {
            process.exitCode = result.status || 1;
            return;
          }
          build = readFileSync(buildFile, 'utf8').trim();
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
        const binary = join(versionsDir, build, 'cyberismo-dev');
        const env = otherBuildEnv();
        const help = spawnSync(binary, ['self', '--help'], {
          encoding: 'utf8',
          env,
        });
        if (!/^\s+sample\b/m.test(help.stdout ?? '')) {
          program.error(
            `${build} predates \`self sample\`${target === 'main' ? '' : '; update the pull request from main'}, or run \`cyberismo-dev self run ${target} -- app\` in a project`,
          );
        }
        const args = ['self', 'sample'];
        if (options.docs) args.push('--docs');
        if (options.fresh) args.push('--fresh');
        const result = spawnSync(binary, args, { stdio: 'inherit', env });
        if (result.error) throw result.error;
        process.exitCode = result.status ?? 1;
      },
    );

  self
    .command('sample')
    .description(
      `Start the app on a copy of this build's module-test project, or of docs if module-test does not open. The copy is kept with the build.`,
    )
    .option('--docs', 'Open the docs project instead of module-test')
    .option('--fresh', 'Start from a new copy of the project')
    .action((options: { docs?: boolean; fresh?: boolean }) => {
      for (const name of options.docs ? ['docs'] : samples) {
        const project = join(buildDir, 'projects', name);
        if (options.fresh) rmSync(project, { recursive: true, force: true });
        if (!existsSync(project)) {
          cpSync(join(samplesDir, name), project, { recursive: true });
        }
        // A sample can trail the schema version of the build.
        const migrated = spawnSync(
          process.execPath,
          ['migrate', '-p', project],
          { stdio: 'inherit' },
        );
        if (migrated.error) throw migrated.error;
        if (migrated.status !== 0) {
          console.error(`${name} does not open in ${buildId}`);
          continue;
        }
        console.log(`Opening ${project}`);
        const result = spawnSync(process.execPath, ['app', '-p', project], {
          stdio: 'inherit',
        });
        if (result.error) throw result.error;
        process.exitCode = result.status ?? 1;
        return;
      }
      process.exitCode = 1;
    });

  self
    .command('list')
    .description('List the downloaded builds')
    .action(() => {
      for (const build of installedBuilds()) {
        console.log(build === active ? `${build} (active)` : build);
      }
    });

  self
    .command('remove')
    .description('Remove the downloaded builds of a pull request or of main')
    .argument('<target>', 'Pull request number, or main')
    .action((target: string) => {
      const builds = buildsOf(target);
      if (builds.includes(active)) {
        program.error(
          `${active} is the active build; switch to another one first`,
        );
      }
      if (builds.length === 0) console.log(`no builds of ${target}`);
      removeBuilds(builds);
    });

  self
    .command('prune')
    .description('Remove all downloaded builds except the active one')
    .action(() => {
      removeBuilds(installedBuilds().filter((build) => build !== active));
    });
}
