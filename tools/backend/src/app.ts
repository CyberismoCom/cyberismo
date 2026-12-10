// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono, type MiddlewareHandler } from 'hono';
import { staticFrontendDir, staticFrontendDirRelative } from './utils.js';
import { frontendFallback, serveFrontend } from './frontend.js';
import { attachProjectDirectory } from './middleware/commandManager.js';
import { errorResponse } from './common/errors.js';
import calculationsRouter from './routes/calculations/index.js';
import cardsRouter from './routes/cards/index.js';
import cardTypesRouter from './routes/cardTypes/index.js';
import connectorsRouter from './routes/connectors/index.js';
import eventsRouter from './routes/events/index.js';
import fieldTypesRouter from './routes/fieldTypes/index.js';
import graphModelsRouter from './routes/graphModels/index.js';
import graphViewsRouter from './routes/graphViews/index.js';
import linkCandidatesRouter from './routes/linkCandidates/index.js';
import linkTypesRouter from './routes/linkTypes/index.js';
import reportsRouter from './routes/reports/index.js';
import skillsRouter from './routes/skills/index.js';
import templatesRouter from './routes/templates/index.js';
import treeRouter from './routes/tree/index.js';
import workflowsRouter from './routes/workflows/index.js';
import labelsRouter from './routes/labels/index.js';
import * as fs from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path, { join } from 'node:path';
import resourcesRouter from './routes/resources/index.js';
import logicProgramsRouter from './routes/logicPrograms/index.js';
import { concurrencyLimit } from './middleware/concurrency.js';
import { isSSGContext } from 'hono/ssg';
import type { AppVars, TreeOptions } from './types.js';
import treeMiddleware from './middleware/tree.js';
import projectRouter from './routes/project/index.js';
import { createMcpRouter } from './routes/mcp/index.js';
import { createSettingsRouter } from './routes/settings/index.js';
import {
  createNoticesRouter,
  createProjectNoticesRouter,
} from './routes/notices/index.js';
import type { AccessPolicy } from './auth/policy.js';
import { createAuthRouter } from './routes/auth/index.js';
import { createAuthMiddleware } from './middleware/auth.js';
import type { AuthProvider } from './auth/types.js';
import { MockAuthProvider } from './auth/mock.js';
import {
  AsciidoctorPdfError,
  PERMIT_READ,
  type HostNoticeProvider,
  type NoticeSources,
  type InstanceSettingsStore,
  type ProjectDirectory,
} from '@cyberismo/data-handler';
import type { AppConfig } from '@cyberismo/model';
import { EventsByProject } from './routes/events/events-by-project.js';
import { createProjectsRouter } from './routes/projects/index.js';
import { simpleMcpAuthRouter } from '@hono/mcp';

/**
 * Create a Hono sub-app with all project-scoped routes.
 */
function createProjectScopedRoutes(
  middleware: MiddlewareHandler,
  notices?: NoticeSources,
): Hono<{ Variables: AppVars }> {
  const projectScoped = new Hono<{ Variables: AppVars }>();
  projectScoped.use('*', middleware);
  projectScoped.route('/calculations', calculationsRouter);
  projectScoped.route('/cards', cardsRouter);
  projectScoped.route('/cardTypes', cardTypesRouter);
  projectScoped.route('/connectors', connectorsRouter);
  projectScoped.route('/events', eventsRouter);
  projectScoped.route('/fieldTypes', fieldTypesRouter);
  projectScoped.route('/graphModels', graphModelsRouter);
  projectScoped.route('/graphViews', graphViewsRouter);
  projectScoped.route('/linkCandidates', linkCandidatesRouter);
  projectScoped.route('/linkTypes', linkTypesRouter);
  projectScoped.route('/reports', reportsRouter);
  projectScoped.route('/skills', skillsRouter);
  projectScoped.route('/templates', templatesRouter);
  projectScoped.route('/tree', treeRouter);
  projectScoped.route('/workflows', workflowsRouter);
  projectScoped.route('/resources', resourcesRouter);
  projectScoped.route('/logicPrograms', logicProgramsRouter);
  projectScoped.route('/labels', labelsRouter);
  projectScoped.route('/project', projectRouter);
  if (notices) {
    projectScoped.route('/notices', createProjectNoticesRouter(notices));
  }
  return projectScoped;
}

/** The number of requests a static site export runs at once. */
const EXPORT_CONCURRENCY = 5;

/** What a host adds to the server; nothing of it unless given. */
export interface HostServices {
  /**
   * Where the instance settings are kept. With it, `/api/settings` is
   * served. What the settings make read-only is the host's to enforce, in
   * its policy.
   */
  settings?: InstanceSettingsStore;
  /** The host's notices, served with the settings' announcements. */
  notices?: HostNoticeProvider;
}

/**
 * Create the Hono app for the backend
 * @param authProvider - Authentication provider
 * @param directory - Directory the projects are opened from
 * @param policy - What users may do; data-handler checks it on every
 *   operation. `allowAll` lets everyone do anything.
 * @param exportPrefixes - The projects a static export serves; set only in
 *   export mode
 * @param host - What the host adds: instance settings and notices.
 */
export function createApp(
  authProvider: AuthProvider,
  directory: ProjectDirectory,
  policy: AccessPolicy,
  opts?: TreeOptions,
  exportPrefixes?: string[],
  multiProjectRoot?: string,
  host: HostServices = {},
) {
  const app = new Hono<{ Variables: AppVars }>();
  const exportMode = exportPrefixes !== undefined;
  const events = new EventsByProject(directory);
  // Where notices come from; none on a static site.
  const notices: NoticeSources | undefined =
    !exportMode && (host.settings || host.notices)
      ? { settings: host.settings, notices: host.notices }
      : undefined;

  // First, so that every route of the export waits here.
  if (exportMode) {
    app.use(concurrencyLimit(EXPORT_CONCURRENCY));
  }

  // Public — no auth middleware (MCP clients call this before they have a token)
  // RFC 9728 resource metadata & OAuth authorization server metadata via @hono/mcp
  const issuer = process.env.OIDC_ISSUER;
  if (issuer) {
    const origin = new URL(issuer).origin;
    app.route(
      '/',
      simpleMcpAuthRouter({
        issuer,
        resourceServerUrl: new URL(`${origin}/mcp`),
      }),
    );
  }

  app.use(treeMiddleware(opts));

  // Public app configuration
  app.get('/api/config', (c) => {
    return c.json({
      staticMode: exportMode,
      logoutUrl: process.env.APP_LOGOUT_URL || '',
      defaultProject: process.env.CYBERISMO_DEFAULT_PROJECT || undefined,
      extensionUrl: process.env.APP_EXTENSION_URL || undefined,
      features: {
        settings: !exportMode && !!host.settings,
        notices: !!notices,
      },
    } satisfies AppConfig);
  });

  // Mock-auth only: let `?role=` and, with the roster on, `?user=` set persistent
  // cookies so role gating and identity can be switched locally without a restart.
  if (authProvider instanceof MockAuthProvider) {
    app.use(authProvider.cookieMiddleware());
  }

  // Apply authentication middleware to all API and MCP routes
  app.use('/api/*', createAuthMiddleware(authProvider));
  app.use('/mcp', createAuthMiddleware(authProvider));
  app.use('/mcp/*', createAuthMiddleware(authProvider));

  // Global routes (no project handle needed)
  app.route('/api/auth', createAuthRouter());
  app.route(
    '/api/projects',
    createProjectsRouter(directory, policy, multiProjectRoot, !!host.settings),
  );
  if (!exportMode && host.settings) {
    app.route(
      '/api/settings',
      createSettingsRouter(host.settings, policy, directory),
    );
  }
  if (notices) {
    app.route('/api/notices', createNoticesRouter(notices, policy));
  }

  // Test-mode reset endpoint: wipes the project dir, restores it from the
  // golden snapshot, and reopens its projects in place. Used by the
  // Playwright e2e harness to restore the project between spec files.
  // Gated by NODE_ENV so it never ships in production.
  if (process.env.NODE_ENV === 'test') {
    app.post('/api/test/reset', async (c) => {
      const projectPath = process.env.npm_config_project_path;
      const goldenPath = process.env.CYBERISMO_GOLDEN_PATH;
      if (!projectPath || !goldenPath) {
        return c.json(
          {
            error:
              'npm_config_project_path and CYBERISMO_GOLDEN_PATH are required for /api/test/reset',
          },
          500,
        );
      }
      // Defense-in-depth: refuse to operate on suspicious paths. NODE_ENV gates
      // route registration, but a misconfigured CI shouldn't be one typo away
      // from wiping a developer's $HOME.
      const resolvedProject = path.resolve(projectPath);
      if (
        path.dirname(resolvedProject) === resolvedProject ||
        resolvedProject === os.homedir()
      ) {
        return c.json(
          {
            error: `Refusing to reset suspicious project path: ${resolvedProject}`,
          },
          400,
        );
      }
      // Windows holds transient locks on files the server has just touched,
      // which surface as EBUSY on the final rmdir. Retry rather than fail the reset.
      await fs.rm(resolvedProject, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
      await fs.cp(goldenPath, resolvedProject, { recursive: true });
      const projects = await directory.list(() => PERMIT_READ);

      if (projects.length === 0) {
        return c.json(
          {
            error: `reset scan found no projects at ${resolvedProject}`,
          },
          500,
        );
      }
      for (const project of projects) {
        await directory.replace(project.prefix);
        events.drop(project.prefix);
      }
      return c.body(null, 204);
    });
  }
  // Tenant-level SSH public key
  app.get('/api/public-key', async (c) => {
    if (!multiProjectRoot) return c.json({ publicKey: null });
    try {
      const content = await readFile(
        join(multiProjectRoot, '.keyholder', 'id_rsa.pub'),
        'utf-8',
      );
      return c.json({ publicKey: content.trim() });
    } catch {
      return c.json({ publicKey: null });
    }
  });

  if (exportPrefixes) {
    // Export mode: mount at each concrete prefix so SSG sees
    // static routes instead of dynamic :projectPrefix patterns it would skip.
    for (const prefix of exportPrefixes) {
      const scoped = createProjectScopedRoutes(
        attachProjectDirectory(directory, events, policy, prefix),
      );
      app.route(`/api/projects/${prefix}`, scoped);
    }
  } else {
    // Normal mode: dynamic :projectPrefix param
    const scoped = createProjectScopedRoutes(
      attachProjectDirectory(directory, events, policy),
      notices,
    );
    app.route('/api/projects/:projectPrefix', scoped);
  }

  // MCP endpoint for AI assistant integration
  app.route('/mcp', createMcpRouter(directory, policy));

  app.use('*', serveFrontend(staticFrontendDirRelative));

  // serve index.html for all other routes
  app.notFound(async (c) => {
    if (
      c.req.path.startsWith('/api') ||
      c.req.path.startsWith('/.well-known')
    ) {
      return c.text('Not Found', 404);
    }
    return frontendFallback(c, path.join(staticFrontendDir, 'index.html'));
  });
  // Error handling
  // Only server faults are logged; client errors are answered, not logged.
  app.onError((err, c) => {
    const { status, body, headers } = errorResponse(err);
    if (status >= 500 && !isSSGContext(c) && process.env.NODE_ENV !== 'test') {
      console.error(err.stack);
    }
    // Diagnostics can carry server paths: always logged, never sent.
    if (err instanceof AsciidoctorPdfError) {
      console.error(err.message, err.diagnostics.join('\n'));
    }
    return c.json(body, status, headers);
  });

  return app;
}
