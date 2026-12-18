// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { MacroTaskState } from '../../shared/interfaces/macros.js';

// The macro tasks of renders a user waits for that are still running, and
// who waits for them to end.
let userTasks = 0;
let whenNoUserTasks: (() => void)[] = [];

const userTaskEnded = () => {
  if (--userTasks > 0) return;
  const waiting = whenNoUserTasks;
  whenNoUserTasks = [];
  for (const resolve of waiting) resolve();
};

/**
 * Resolves once no render a user waits for has a macro task running, at
 * once when none has: background work waits for it before each card.
 */
export function userRendersDone(): Promise<void> {
  if (userTasks === 0) return Promise.resolve();
  return new Promise((resolve) => whenNoUserTasks.push(resolve));
}

export default class TaskQueue {
  private tasks: MacroTaskState[] = [];

  /**
   * @param forUser Whether a user waits for the render; its running tasks
   *   make userRendersDone() wait. Search's background renders are not.
   */
  constructor(private readonly forUser = true) {}

  /**
   * Pushes a task to the task queue
   * @param task The task to push
   */
  public push(task: MacroTaskState) {
    this.tasks.push(task);
    if (this.forUser) {
      userTasks++;
      void task.promise.then(userTaskEnded, userTaskEnded);
    }
  }

  /**
   * Finds an existing task based on its id
   * @param globalId unique id across both macro classes and instances
   * @param localId Id within the instance
   * @returns task if found else undefined
   */
  public find(globalId: string, localId: number) {
    return this.tasks.find(
      (task) => task.globalId === globalId && task.localId === localId,
    );
  }

  /**
   * Waits for all tasks to be done
   */
  public async waitAll() {
    for (const task of this.tasks) {
      await task.promise;
    }
  }

  /**
   * Waits for a single task to be done
   * @param task task to wait
   */
  public async waitTask(task: MacroTaskState) {
    await task.promise;
  }

  /**
   * Removes all tasks. If they are running, they continue to run because they are promises
   */
  public async reset() {
    this.tasks = [];
  }

  /**
   * When iterating over task queue, it'll return each task
   */
  public [Symbol.iterator]() {
    let index = 0;
    const tasks = this.tasks;

    return {
      next(): IteratorResult<MacroTaskState> {
        if (index < tasks.length) {
          return { value: tasks[index++], done: false };
        } else {
          return { value: undefined, done: true };
        }
      },
    };
  }
}
