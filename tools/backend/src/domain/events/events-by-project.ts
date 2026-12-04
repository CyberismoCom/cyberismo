// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ChangeSetLifecycleEvent } from '@cyberismo/model';
import { SYSTEM_ACTOR, type ProjectDirectory } from '@cyberismo/data-handler';
import { ProjectEvents } from './project-events.js';

// The events of one project, and of those of its changesets that were asked
// for.
interface Held {
  events: ProjectEvents;
  // By changeset id; dropped when the changeset's checkout is closed.
  changeSets: Map<string, Promise<ProjectEvents>>;
  // Stops following the lifecycle of the project's changesets; set once
  // they are followed.
  following?: Promise<(() => void) | undefined>;
}

/**
 * The events of each project of a directory, by prefix, and of each of its
 * changesets, by prefix and id. A project's events follow its changes,
 * read through a system handle, from first use. Its changesets' lifecycle
 * is followed once a connection to its events is prepared, or a
 * changeset's events are asked for: each lifecycle event goes to the
 * project's events and to the changeset's.
 * A changeset's events follow the changes of its checkout, and are dropped
 * when the pool closes that checkout; the next use follows the checkout
 * opened then.
 */
export class EventsByProject {
  private readonly projects = new Map<string, Held>();

  constructor(private readonly directory: ProjectDirectory) {}

  /**
   * The events of the project with `prefix`.
   * @throws ProjectNotFoundError if the directory has no such project.
   */
  async for(prefix: string): Promise<ProjectEvents> {
    return (await this.held(prefix)).events;
  }

  /**
   * The events of the changeset `id` of the project with `prefix`.
   * @throws ProjectNotFoundError if the directory has no such project.
   * @throws what opening the changeset throws: ChangeSetNotFoundError,
   *   ChangeSetClosedError or ChangeSetsUnavailableError.
   */
  async forChangeSet(prefix: string, id: string): Promise<ProjectEvents> {
    const held = await this.held(prefix);
    // Followed before the checkout is opened, so that its close is heard.
    await this.follow(held);
    let events = held.changeSets.get(id);
    if (!events) {
      const opening = this.directory
        .open(prefix, SYSTEM_ACTOR, undefined, { target: id })
        .then(
          (ws) =>
            new ProjectEvents(ws.changes, { workspace: { changeSet: id } }),
        );
      held.changeSets.set(id, opening);
      opening.catch(() => {
        if (held.changeSets.get(id) === opening) {
          held.changeSets.delete(id);
        }
      });
      events = opening;
    }
    return events;
  }

  // The events of the project with `prefix`, made on first use.
  private async held(prefix: string): Promise<Held> {
    const known = this.projects.get(prefix);
    if (known) {
      return known;
    }
    const ws = await this.directory.open(prefix, SYSTEM_ACTOR);
    // Another request may have created them while this one waited.
    let held = this.projects.get(prefix);
    if (!held) {
      const made: Held = {
        events: new ProjectEvents(ws.changes, {
          prepare: () => this.follow(made),
        }),
        changeSets: new Map(),
      };
      this.projects.set(prefix, made);
      // An event names the project's prefix once its write is done, so a
      // rename is followed as the directory follows it.
      ws.changes.subscribe(({ project }) => this.rename(made, project));
      held = made;
    }
    return held;
  }

  // Follows the lifecycle of the changesets of the project `held` is of,
  // once. A project that cannot have changesets has none to follow.
  private follow(held: Held): Promise<unknown> {
    held.following ??= (async () => {
      const prefix = this.prefixOf(held);
      const changeSets =
        prefix === undefined
          ? undefined
          : await this.directory.changeSets?.(prefix, SYSTEM_ACTOR);
      return changeSets?.subscribe((event) => this.lifecycle(held, event));
    })().catch((error: unknown) => {
      held.following = undefined;
      console.error('Following the changesets failed', error);
      return undefined;
    });
    return held.following;
  }

  // Tells the project's events and the changeset's of a lifecycle event.
  // A closed changeset's events are told last, then dropped.
  private lifecycle(held: Held, event: ChangeSetLifecycleEvent) {
    held.events.changeSetUpdated(event);
    const own = held.changeSets.get(event.id);
    if (!own) {
      return;
    }
    if (event.action === 'closed') {
      held.changeSets.delete(event.id);
    }
    void own.then(
      (events) =>
        event.action === 'closed'
          ? events.changeSetClosed(event)
          : events.changeSetUpdated(event),
      () => {},
    );
  }

  // The prefix `held` is under now.
  private prefixOf(held: Held): string | undefined {
    for (const [prefix, known] of this.projects) {
      if (known === held) {
        return prefix;
      }
    }
    return undefined;
  }

  // Keeps `held` under `prefix`, its project's prefix now, unless another
  // project's events hold it.
  private rename(held: Held, prefix: string) {
    if (this.projects.has(prefix)) {
      return;
    }
    const old = this.prefixOf(held);
    if (old !== undefined) {
      this.projects.delete(old);
      this.projects.set(prefix, held);
    }
  }

  /**
   * Disposes the events of the project and of its changesets, closing their
   * connections, and stops following its changesets.
   */
  drop(prefix: string) {
    const held = this.projects.get(prefix);
    if (!held) {
      return;
    }
    this.projects.delete(prefix);
    held.events.dispose();
    for (const events of held.changeSets.values()) {
      void events.then(
        (opened) => opened.dispose(),
        () => {},
      );
    }
    held.changeSets.clear();
    void held.following?.then((stop) => stop?.());
  }
}
