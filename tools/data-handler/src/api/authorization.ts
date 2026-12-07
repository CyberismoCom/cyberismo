// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Authorization. Every public operation of a workspace declares the action
 * it needs with `requires`, and is refused with ActionDeniedError unless the
 * handle's permits allow it. Who may take which action is the host's policy,
 * handed to a workspace as its `Permits` when it is opened.
 *
 * Permits gate the operations a caller may start, not everything those
 * operations cause or reveal; see the Authorization section of
 * ARCHITECTURE.md.
 */

import {
  actionCovers,
  type Action,
  type ActionRequest,
} from '@cyberismo/model';
import { ActionDeniedError } from '../shared/exceptions/index.js';

/**
 * The host's answer to whether a handle's actor may take an action. Only
 * `true` allows; anything else, a Promise included, refuses.
 */
export type Permits = (request: ActionRequest) => boolean;

/**
 * Whether `permits` allow `request`: only when they answer `true`. The
 * request is frozen first, so permits cannot change what a later check of
 * the same request sees.
 */
export function allows(permits: Permits, request: ActionRequest): boolean {
  return permits(Object.freeze(request)) === true;
}

/** Every action is allowed: a local, single-user host such as the CLI. */
export const PERMIT_ALL: Permits = () => true;

/** Only reading the project, and the actions under it, is allowed. */
export const PERMIT_READ: Permits = (request) =>
  actionCovers('project.read', request.action);

/**
 * Whether `permits` allow anything in a project: reading it, writing its
 * cards, or changing its configuration.
 */
export function permitsAnything(permits: Permits): boolean {
  return (
    allows(permits, { action: 'project.read' }) ||
    allows(permits, { action: 'cards.write' }) ||
    allows(permits, { action: 'configuration.write' })
  );
}

const REQUIREMENT = Symbol('requirement');

/**
 * Refuses with ActionDeniedError unless `permits` allow `request`. For
 * operations that are not facade methods, such as the directory's.
 */
export function demand(permits: Permits, request: ActionRequest): void {
  if (!allows(permits, request)) {
    throw new ActionDeniedError(request);
  }
}

/**
 * The permits a handle, or a facade it made, carries in its private
 * `permits`; none allowed when it carries none.
 */
function permitsOf(instance: object): Permits {
  return (instance as { permits?: Permits }).permits ?? (() => false);
}

/**
 * Refuses with ActionDeniedError unless the permits `handle` was opened with
 * allow `request`; fails closed for an object without permits. For a
 * function that works on a handle outside its facades, such as
 * renameProject.
 */
export function demandOf(handle: object, request: ActionRequest): void {
  demand(permitsOf(handle), request);
}

/**
 * Gives what one call of an operation needs, from the call's arguments,
 * with `this` the facade called, when that is not the declared action:
 * e.g. a write to a template card needs configuration.write, not
 * cards.write. Undefined when the declared action is what the call needs.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Resolver = (this: any, ...args: any[]) => ActionRequest | undefined;

/**
 * Declares the action a workspace operation needs, and refuses a call with
 * ActionDeniedError when the facade's permits do not allow it. The check runs
 * before the operation takes its lock, so it goes outermost, above
 * `read`/`write`, and the refusal is thrown at the call, by async
 * operations too. Fails closed: a facade without permits is refused. An
 * operation that needs a second action stacks a second `requires` under the
 * first; the outermost one is the action it declares.
 *
 * @param action What the operation needs in general.
 * @param resolve What one call needs, from the call's arguments (see
 *   Resolver); `action` when not given.
 */
export function requires(action: Action, resolve?: Resolver) {
  const request: ActionRequest = { action };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return function <Operation extends (this: object, ...args: any[]) => any>(
    target: Operation,
  ): Operation {
    // A refusal is thrown at the call, before the operation starts, even by
    // an async operation: no caller in the hosts relies on it rejecting,
    // and an awaiting caller sees the same error either way.
    const checked = function (this: object, ...args: unknown[]): unknown {
      demand(permitsOf(this), callRequest(this, request, resolve, args));
      return target.apply(this, args);
    };
    Object.defineProperty(checked, REQUIREMENT, { value: request });
    return checked as Operation;
  };
}

// What one call needs: the request the resolver gives, or the declared one.
function callRequest(
  facade: object,
  request: ActionRequest,
  resolve: Resolver | undefined,
  args: unknown[],
): ActionRequest {
  return resolve?.apply(facade, args) ?? request;
}

/**
 * What `requires` declared an operation (a method, or a getter's function)
 * needs in general, or undefined when it declared nothing.
 */
export function requirementOf(operation: unknown): ActionRequest | undefined {
  if (typeof operation !== 'function') {
    return undefined;
  }
  return (operation as unknown as Record<symbol, ActionRequest | undefined>)[
    REQUIREMENT
  ];
}
