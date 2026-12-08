// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Hono } from 'hono';
import { disableSSG } from 'hono/ssg';
import { streamSSE, type SSEMessage } from 'hono/streaming';
import { allowedActions, allows, demand } from '@cyberismo/data-handler';
import { PROJECT_ACTIONS } from '@cyberismo/model';
import { zValidator } from '../../middleware/zvalidator.js';
import { computeLifetimeMs } from './lifetime.js';
import { presenceSchema } from './schema.js';

const HEARTBEAT_INTERVAL_MS = 30_000;

const router = new Hono();

router.get('/', disableSSG(), (c) => {
  // The stream reads the project through no operation of data-handler's.
  const permits = c.get('permits');
  demand(permits, { action: 'project.read' });
  const events = c.get('events');
  const user = c.get('user');
  return streamSSE(c, async (stream) => {
    if (stream.aborted) return;
    let finish: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let stopped = false;
    let release = () => {};
    const stop = () => {
      if (stopped) return;
      stopped = true;
      release();
      finish();
    };
    // Ends the stream after one last message. Deliberately does not call
    // `release()`: a rotating connection has been retired, and disconnecting
    // it would drop the presence entry that bridges the client's reconnect.
    const terminate = (message: SSEMessage) => {
      if (stopped) return;
      stopped = true;
      clearInterval(heartbeat);
      clearTimeout(rotate);
      void stream.writeSSE(message).then(finish);
    };
    // Hono swallows stream write errors; `onAbort` is the only teardown signal.
    stream.onAbort(stop);
    // The events ask the permits at each delivery, and end the stream once
    // they no longer let the user read the project.
    const { connectionId, actions } = events.connect(user, permits, {
      send: (message) => void stream.writeSSE(message),
      close: stop,
      terminate,
    });
    const opened = String(actions);
    release = () => events.disconnect(connectionId);
    // The client reconnects, and its new `ready` brings the current actions
    // and presence.
    const rotateNow = () => {
      events.retire(connectionId);
      terminate({ event: 'rotating', data: '' });
    };
    const heartbeat = setInterval(() => {
      if (!allows(permits, { action: 'project.read' })) return stop();
      // What the user may do changed, e.g. a freeze: start over rather than
      // patch what the client was told under the old actions.
      if (String(allowedActions(permits, PROJECT_ACTIONS)) !== opened) {
        return rotateNow();
      }
      void stream.writeSSE({ event: 'hb', data: '' });
    }, HEARTBEAT_INTERVAL_MS);
    const rotate = setTimeout(rotateNow, computeLifetimeMs(c.get('tokenExp')));
    try {
      await closed;
    } finally {
      clearInterval(heartbeat);
      clearTimeout(rotate);
      stop();
    }
  });
});

router.put('/presence', zValidator('json', presenceSchema), (c) => {
  const { connectionId, sequence, cardKey, mode } = c.req.valid('json');
  // Presence reads the project through no operation of data-handler's.
  demand(c.get('permits'), { action: 'project.read' });
  if (cardKey && !c.get('ws').cards.has(cardKey)) {
    return c.json({ error: 'Card not found' }, 404);
  }
  const events = c.get('events');
  const known = events.update(
    connectionId,
    c.get('user').id,
    sequence,
    cardKey,
    mode,
  );
  if (!known) {
    return c.json({ error: 'Presence connection not found' }, 404);
  }
  return c.body(null, 204);
});

export default router;
