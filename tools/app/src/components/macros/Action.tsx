// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Button, Tooltip } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  DEFAULT_BUTTON_VARIANT,
  type ActionButtonOptions,
} from '@cyberismo/model';
import type { MacroContext } from '.';
import { ActionLostError, useCardMutations } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useAppDispatch, useAppSelector } from '@/lib/hooks';
import { addNotification } from '@/lib/slices/notifications';
import { selectProjectPrefix } from '@/lib/slices/project';
import { ApiCallError } from '@/lib/swr';

// At most this many created cards are linked in the success toast.
const LINKS_SHOWN = 10;

export type ActionProps = ActionButtonOptions & MacroContext;

// The message of a failed click.
function failureMessage(error: unknown, t: TFunction): string {
  if (error instanceof ActionLostError) {
    return t(
      error.refreshed ? 'action.lostRefreshed' : 'action.lostNotRefreshed',
    );
  }
  // A busy server that applied nothing says so in the details, and the click
  // can be retried. A later program's failure names the program, and its
  // message says what was kept. Without either, the server was busy when
  // the click's changes were being completed: they may have been applied.
  if (error instanceof ApiCallError && error.response.status === 503) {
    if (error.details?.applied === false) {
      const seconds = Number(error.response.headers.get('Retry-After'));
      return Number.isInteger(seconds) && seconds > 0
        ? t('action.busyIn', { count: seconds })
        : t('action.busy');
    }
    if (error.details?.program === undefined) {
      return t('action.maybeApplied', { reason: error.message });
    }
  }
  return error instanceof Error ? error.message : t('unknownError');
}

export default function Action({
  buttonLabel,
  cardKey,
  programs,
  preview,
  variant = DEFAULT_BUTTON_VARIANT,
}: ActionProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  // An action changes project cards only, even when it is on a template
  // card, so it needs what project card writes do.
  const canEdit = useCan('cards.write');
  const prefix = useAppSelector(selectProjectPrefix);
  const { runAction, isUpdating } = useCardMutations(cardKey);
  const running = isUpdating('action');
  const blocked = !canEdit;

  const run = async () => {
    if (blocked || running) return;
    if (preview) {
      dispatch(
        addNotification({ message: t('action.preview'), type: 'success' }),
      );
      return;
    }
    try {
      const { created } = (await runAction(programs))!;
      if (created.length === 0) {
        dispatch(
          addNotification({ message: t('action.ran'), type: 'success' }),
        );
        return;
      }
      const more = created.length - LINKS_SHOWN;
      dispatch(
        addNotification({
          message: t('action.created', { count: created.length }),
          type: 'success',
          links: created.slice(0, LINKS_SHOWN).map(({ key, title }) => ({
            label: title || key,
            href: `/workspaces/${prefix}/cards/${key}`,
          })),
          ...(more > 0 && { more: t('action.more', { count: more }) }),
        }),
      );
    } catch (error) {
      dispatch(
        addNotification({
          message: failureMessage(error, t),
          type: 'error',
        }),
      );
    }
  };

  return (
    // aria-disabled keeps the button focusable so the reason is reachable
    <Tooltip title={blocked ? t('permissions.notPermitted') : ''} describeChild>
      <Button
        variant={variant}
        loading={running}
        aria-disabled={blocked || undefined}
        sx={(theme) =>
          blocked
            ? {
                ...theme.variants[`${variant}Disabled`].primary,
                '&:hover': theme.variants[`${variant}Disabled`].primary,
                cursor: 'not-allowed',
              }
            : {}
        }
        onClick={run}
      >
        {buttonLabel}
      </Button>
    </Tooltip>
  );
}
