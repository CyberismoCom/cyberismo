// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The changesets of a project, under `/api/projects/:projectPrefix/changesets`.
 * A changeset is a branch of the project, worked in apart from it until it
 * is merged or discarded. Any editor may act on any changeset; readers may
 * look. Errors map to statuses in `common/errors.ts`: an unknown changeset
 * is 404, a closed one 410, one that something else holds 409
 * `changeset-busy` with Retry-After, and each merge refusal 409 with its own
 * code. A project that cannot have changesets answers 409.
 *
 * | Method and path                                    | Role   | Does |
 * | -------------------------------------------------- | ------ | ---- |
 * | `GET /` `?includeClosed=true`                      | reader | The changesets, oldest first |
 * | `POST /` `{ title, activate? }`                    | editor | Starts one from the project (201) |
 * | `GET /active`                                      | reader | `{ changeSet }`: the one the user works in, or null |
 * | `PUT /active` `{ id }`                             | editor | The user works in that changeset (204) |
 * | `DELETE /active`                                   | editor | The user works in the project again (204) |
 * | `GET /:id`                                         | reader | One changeset, open or closed |
 * | `DELETE /:id`                                      | editor | Discards it (204) |
 * | `POST /:id/update` `{ decisions? }`                | editor | Updates it with the project: an UpdateResult; a stop is 200 too |
 * | `POST /:id/update/cancel`                          | editor | Cancels an update that stopped, forgetting its answers (204) |
 * | `POST /:id/drop-unrecorded`                        | editor | Drops the changes not made through Cyberismo (204) |
 * | `DELETE /:id/recovered-edits`                      | editor | Drops the edits saved when an update or revert stopped, its `recoveredEdits` (204) |
 * | `POST /:id/merge`                                  | editor | Merges it into the project as the user: a MergeResult |
 * | `GET /:id/merge-check`                             | reader | What a merge would meet now, without merging: a MergeCheck |
 * | `GET /:id/changes`                                 | reader | What it changes: a ChangeList |
 * | `GET /:id/changes/:cardKey`                        | reader | One changed card before and after: a CardDiff |
 * | `GET /:id/changes/:cardKey/attachments/:oid`       | reader | The bytes of an attachment its card diff names |
 * | `PUT /:id/changes/:cardKey/reviewed` `{ reviewed, fingerprint }` | editor | Marks the card reviewed as seen, or takes the mark back (204) |
 * | `GET /:id/changes/:cardKey/revert-plan`            | reader | What reverting the card drops: a RevertPlan |
 * | `POST /:id/changes/:cardKey/revert` `{ planId, decisions? }` | editor | Reverts the card as planned: an UpdateResult |
 *
 * Inside a changeset, every route of the project is served under
 * `/api/projects/:projectPrefix/changesets/:changeSetId/...`, against the
 * changeset instead of the project: for example `.../cards/:key` reads and
 * writes the card in the changeset, and `.../events` streams the
 * changeset's card changes. `app.ts` mounts them after this router, whose
 * paths below an id (`changes`, `update`, `merge` and so on) name no route
 * of the project. A changeset's id names it there; 'main' and 'active' do
 * not.
 *
 * The project's event stream sends `changeset.updated`
 * `{ id, action, at, progress?, userId?, userName? }` for each lifecycle
 * event of its changesets: started, activated, deactivated, updating (with
 * progress), updated, stopped, reviewed, reverted, merged, discarded and
 * closed. A changeset's stream sends those of that changeset while its
 * checkout is open. Closed means the server closed the checkout, as a merge
 * or a discard does first, or because it was unused: the changeset's stream
 * ends with it, and a client connects again if the changeset is still
 * open. Only those who may see identities are told who acted. The server
 * follows a project's changesets from the first use of the project
 * through it, so every lifecycle event caused in this server process is
 * told, also one caused through its MCP endpoint. Changes made by another
 * process, such as the CLI or an MCP server over stdio, are not told: the
 * app sees them when it reads again.
 *
 * The project's stream also sends `project.updated` `{ commit? }` when the
 * project may have moved on: a write committed, or, when the project does
 * not commit its writes, left changes that are not committed (these count
 * as moving on, since an update or a merge commits them first); a
 * changeset was merged; or the project was read again. The project's
 * changesets may be behind it then; read them again to see. Changes made
 * with plain git, or by hand, are not told.
 */

import { Hono, type Context } from 'hono';
import { disableSSG } from 'hono/ssg';
import { requireRole } from '../../middleware/auth.js';
import { zValidator } from '../../middleware/zvalidator.js';
import { UserRole } from '../../types.js';
import {
  activateChangeSetSchema,
  attachmentParamSchema,
  changedCardParamSchema,
  changeSetParamSchema,
  listChangeSetsQuerySchema,
  reviewedSchema,
  revertSchema,
  startChangeSetSchema,
  updateChangeSetSchema,
} from './schema.js';
import { changeSetsOf } from './service.js';

const router = new Hono();
router.use('*', disableSSG());

// The user's changesets of the project in the path. The router is mounted
// only where the path has the prefix: a static export has no changesets.
// The event streams are told of their lifecycle; a project that could not
// have changesets before is followed once it can.
const changeSets = async (c: Context) => {
  const prefix = c.req.param('projectPrefix')!;
  await c.get('eventsByProject').followChangeSets(prefix);
  return changeSetsOf(c.get('directory'), prefix, c.get('user'));
};

router.get(
  '/',
  requireRole(UserRole.Reader),
  zValidator('query', listChangeSetsQuerySchema),
  async (c) => {
    const { includeClosed } = c.req.valid('query');
    return c.json(
      await (
        await changeSets(c)
      ).list({ includeClosed: includeClosed === 'true' }),
    );
  },
);

router.post(
  '/',
  requireRole(UserRole.Editor),
  zValidator('json', startChangeSetSchema),
  async (c) => {
    const { title, activate } = c.req.valid('json');
    return c.json(await (await changeSets(c)).start(title, { activate }), 201);
  },
);

// Before '/:id', which would take 'active' as an id.
router.get('/active', requireRole(UserRole.Reader), async (c) => {
  return c.json({ changeSet: (await (await changeSets(c)).active()) ?? null });
});

router.put(
  '/active',
  requireRole(UserRole.Editor),
  zValidator('json', activateChangeSetSchema),
  async (c) => {
    await (await changeSets(c)).activate(c.req.valid('json').id);
    return c.body(null, 204);
  },
);

router.delete('/active', requireRole(UserRole.Editor), async (c) => {
  await (await changeSets(c)).deactivate();
  return c.body(null, 204);
});

router.get(
  '/:id',
  requireRole(UserRole.Reader),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    return c.json(await (await changeSets(c)).get(c.req.valid('param').id));
  },
);

router.delete(
  '/:id',
  requireRole(UserRole.Editor),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    await (await changeSets(c)).discard(c.req.valid('param').id);
    return c.body(null, 204);
  },
);

router.post(
  '/:id/update',
  requireRole(UserRole.Editor),
  zValidator('param', changeSetParamSchema),
  zValidator('json', updateChangeSetSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { decisions } = c.req.valid('json');
    return c.json(await (await changeSets(c)).update(id, { decisions }));
  },
);

router.post(
  '/:id/update/cancel',
  requireRole(UserRole.Editor),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    await (await changeSets(c)).cancelUpdate(c.req.valid('param').id);
    return c.body(null, 204);
  },
);

router.post(
  '/:id/drop-unrecorded',
  requireRole(UserRole.Editor),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    await (await changeSets(c)).dropUnrecorded(c.req.valid('param').id);
    return c.body(null, 204);
  },
);

router.delete(
  '/:id/recovered-edits',
  requireRole(UserRole.Editor),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    await (await changeSets(c)).dropRecoveredEdits(c.req.valid('param').id);
    return c.body(null, 204);
  },
);

router.post(
  '/:id/merge',
  requireRole(UserRole.Editor),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    return c.json(await (await changeSets(c)).merge(c.req.valid('param').id));
  },
);

router.get(
  '/:id/merge-check',
  requireRole(UserRole.Reader),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    return c.json(
      await (await changeSets(c)).mergeCheck(c.req.valid('param').id),
    );
  },
);

router.get(
  '/:id/changes',
  requireRole(UserRole.Reader),
  zValidator('param', changeSetParamSchema),
  async (c) => {
    return c.json(await (await changeSets(c)).changes(c.req.valid('param').id));
  },
);

router.get(
  '/:id/changes/:cardKey',
  requireRole(UserRole.Reader),
  zValidator('param', changedCardParamSchema),
  async (c) => {
    const { id, cardKey } = c.req.valid('param');
    return c.json(await (await changeSets(c)).cardDiff(id, cardKey));
  },
);

router.get(
  '/:id/changes/:cardKey/attachments/:oid',
  requireRole(UserRole.Reader),
  zValidator('param', attachmentParamSchema),
  async (c) => {
    const { id, cardKey, oid } = c.req.valid('param');
    const attachment = await (await changeSets(c)).attachment(id, cardKey, oid);
    return new Response(new Uint8Array(attachment.fileBuffer), {
      headers: {
        'Content-Type': attachment.mimeType,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`,
        // An object id always names the same bytes.
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    });
  },
);

router.put(
  '/:id/changes/:cardKey/reviewed',
  requireRole(UserRole.Editor),
  zValidator('param', changedCardParamSchema),
  zValidator('json', reviewedSchema),
  async (c) => {
    const { id, cardKey } = c.req.valid('param');
    const body = c.req.valid('json');
    await (
      await changeSets(c)
    ).markReviewed(
      id,
      cardKey,
      body.reviewed,
      body.reviewed ? { fingerprint: body.fingerprint } : {},
    );
    return c.body(null, 204);
  },
);

router.get(
  '/:id/changes/:cardKey/revert-plan',
  requireRole(UserRole.Reader),
  zValidator('param', changedCardParamSchema),
  async (c) => {
    const { id, cardKey } = c.req.valid('param');
    return c.json(await (await changeSets(c)).revertPlan(id, cardKey));
  },
);

router.post(
  '/:id/changes/:cardKey/revert',
  requireRole(UserRole.Editor),
  zValidator('param', changedCardParamSchema),
  zValidator('json', revertSchema),
  async (c) => {
    const { id, cardKey } = c.req.valid('param');
    const { planId, decisions } = c.req.valid('json');
    return c.json(
      await (await changeSets(c)).revert(id, cardKey, { planId, decisions }),
    );
  },
);

export default router;
