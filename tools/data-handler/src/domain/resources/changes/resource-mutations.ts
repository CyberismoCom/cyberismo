// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Checkout } from '../../../state/checkout/checkout.js';
import { dispatch } from './dispatcher.js';
import type { MutationContext, MutationOrigin } from './handler.js';
import { ConfigurationLogger } from '../../../infra/replay-log/configuration-logger.js';
import { runWithDefaultCommitMessage } from '../../../infra/tx/commit-context.js';
import {
  resourceName,
  resourceNameToString,
} from '../../../shared/utils/resource-utils.js';
import type { ChangeOperation, MutationInput, Warning } from '@cyberismo/model';

// Generic edit surfaces (CLI strings, HTTP bodies) encode a rename as a
// 'change' on the 'name' key. Normalize here so handlers only ever see
// kind 'rename'.
function normalized(input: MutationInput): MutationInput {
  if (
    input.kind === 'edit' &&
    input.updateKey.key === 'name' &&
    input.operation.name === 'change'
  ) {
    const to = (input.operation as ChangeOperation<string>).to;
    return {
      kind: 'rename',
      target: input.target,
      newIdentifier: resourceName(to).identifier,
    };
  }
  return input;
}

const typeLabels: Record<string, string> = {
  calculations: 'calculation',
  cardTypes: 'card type',
  fieldTypes: 'field type',
  graphModels: 'graph model',
  graphViews: 'graph view',
  linkTypes: 'link type',
  reports: 'report',
  skills: 'skill',
  templates: 'template',
  workflows: 'workflow',
};

// Label of `type` in commit subjects; an unknown type is its own label.
function typeLabel(type: string): string {
  return Object.hasOwn(typeLabels, type) ? typeLabels[type] : type;
}

/** Commit subject of creating `name`, a resource of `type`. */
export function createSubject(type: string, name: string): string {
  return `Create ${typeLabel(type)} ${name}`;
}

/** Commit subject of removing `name`, a resource of `type`. */
export function removeSubject(type: string, name: string): string {
  return `Remove ${typeLabel(type)} ${name}`;
}

function defaultCommitMessage(input: MutationInput): string {
  switch (input.kind) {
    case 'create':
      return createSubject(
        input.target.type,
        resourceNameToString(input.target),
      );
    case 'edit':
      return `Update ${resourceNameToString(input.target)}`;
    case 'delete':
      return `Delete ${resourceNameToString(input.target)}`;
    case 'rename':
      return `Rename ${resourceNameToString(input.target)} to ${input.newIdentifier}`;
  }
}

export class ResourceMutations {
  constructor(private checkout: Checkout) {}

  async apply(
    rawInput: MutationInput,
    origin: MutationOrigin = { kind: 'local' },
  ): Promise<{ warnings: Warning[] }> {
    const input = normalized(rawInput);
    const ctx: MutationContext = {
      checkout: this.checkout,
      input,
      cardTypeRenames:
        origin.kind === 'replay' ? origin.cardTypeRenames : undefined,
      warnings: [],
    };
    const { handler, classification } = dispatch(ctx);

    if (origin.kind === 'replay') {
      // Replay applies the cascade only: the resource change is already
      // materialized by the module-file overwrite, and replayed entries
      // are never recorded in the host project's log (the host's own
      // consumers replay the module chain themselves).
      await runWithDefaultCommitMessage(defaultCommitMessage(input), () =>
        this.checkout.lock.write(async () => {
          await handler.applyCascade(ctx);
        }),
      );
      return { warnings: ctx.warnings };
    }

    await runWithDefaultCommitMessage(defaultCommitMessage(input), () =>
      this.checkout.lock.write(async () => {
        await handler.apply(ctx);
        this.recordChange(input);
        if (classification !== 'none') {
          await this.recordLogEntry(input);
        }
      }),
    );
    return { warnings: ctx.warnings };
  }

  // Records the resources the change wrote into the running write.
  private recordChange(input: MutationInput) {
    const resources = this.checkout.lock.currentTx()?.touched.resources;
    resources?.add(resourceNameToString(input.target));
    if (input.kind === 'rename') {
      resources?.add(
        resourceNameToString({
          ...input.target,
          identifier: input.newIdentifier,
        }),
      );
    }
  }

  private async recordLogEntry(input: MutationInput): Promise<void> {
    if (input.kind === 'edit') {
      await ConfigurationLogger.log(this.checkout.basePath, {
        operation: 'resource_update',
        target: `${input.target.prefix}/${input.target.type}/${input.target.identifier}`,
        parameters: {
          type: input.target.type,
          operation: input.operation,
          key: input.updateKey.key,
        },
      });
    } else if (input.kind === 'delete') {
      await ConfigurationLogger.log(this.checkout.basePath, {
        operation: 'resource_delete',
        target: `${input.target.prefix}/${input.target.type}/${input.target.identifier}`,
        parameters: { type: input.target.type },
      });
    } else if (input.kind === 'rename') {
      const oldName = `${input.target.prefix}/${input.target.type}/${input.target.identifier}`;
      const newName = `${input.target.prefix}/${input.target.type}/${input.newIdentifier}`;
      await ConfigurationLogger.log(this.checkout.basePath, {
        operation: 'resource_rename',
        target: oldName,
        parameters: {
          type: input.target.type,
          operation: { name: 'change', target: oldName, to: newName },
        },
      });
    }
  }
}
