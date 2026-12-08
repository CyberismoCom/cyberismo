// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCard } from '@/lib/api';
import { Button, Tooltip } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import type { MacroContext } from '.';
import { useAppDispatch, useAppRouter } from '@/lib/hooks';
import { addNotification } from '@/lib/slices/notifications';
import { useState } from 'react';
import {
  DEFAULT_BUTTON_VARIANT,
  type ButtonVariant,
  type LinkDirection,
} from '@cyberismo/model';
import { UserRole, useHasMinRole } from '@/lib/auth';

export type CreateCardsProps = {
  buttonLabel: string;
  template: string;
  cardKey?: string;
  variant?: ButtonVariant;
  link?: {
    linkType: string;
    direction: LinkDirection;
    cardKey: string;
    description?: string;
  };
} & MacroContext;

export default function CreateCards({
  buttonLabel,
  template,
  cardKey,
  macroKey,
  preview,
  link,
  variant = DEFAULT_BUTTON_VARIANT,
}: CreateCardsProps) {
  const canEdit = useHasMinRole(UserRole.Editor);
  const { t } = useTranslation();
  const { createCard, isUpdating } = useCard(cardKey || macroKey);
  const { createLink } = useCard(link?.cardKey || null);
  const dispatch = useAppDispatch();
  const [loading, setLoading] = useState(false);
  const router = useAppRouter();

  return (
    <Tooltip
      title={t('permissions.editorRequired')}
      disableHoverListener={canEdit}
    >
      <span>
        <Button
          variant={variant}
          loading={loading}
          disabled={!canEdit || isUpdating()}
          onClick={async () => {
            try {
              if (preview) {
                dispatch(
                  addNotification({
                    message: t('createCard.macro.preview'),
                    type: 'success',
                  }),
                );
                return;
              }
              setLoading(true);
              const cards = await createCard(template);
              dispatch(
                addNotification({
                  message: t('createCard.success'),
                  type: 'success',
                }),
              );

              if (cards && cards.length > 0) {
                if (link) {
                  const rootCards = cards.filter(
                    (card) => card.parent === (cardKey || macroKey),
                  );
                  if (rootCards.length > 0) {
                    try {
                      const linkResults = await Promise.allSettled(
                        rootCards.map((card) =>
                          createLink(
                            card.key,
                            link.linkType,
                            link.description,
                            link.direction,
                          ),
                        ),
                      );

                      const successful = linkResults.filter(
                        (result) => result.status === 'fulfilled',
                      ).length;
                      const failed = linkResults.filter(
                        (result) => result.status === 'rejected',
                      ).length;

                      if (successful > 0) {
                        dispatch(
                          addNotification({
                            message: t('createLink.success', {
                              count: successful,
                            }),
                            type: 'success',
                          }),
                        );
                      }

                      if (failed > 0) {
                        dispatch(
                          addNotification({
                            message: t('createLink.partialFailure', {
                              count: failed,
                            }),
                            type: 'error',
                          }),
                        );
                      }
                    } catch (e) {
                      dispatch(
                        addNotification({
                          message:
                            e instanceof Error ? e.message : t('unknownError'),
                          type: 'error',
                        }),
                      );
                    }
                  }
                }
              }
              router.push(`/cards/${cards[0].key}`);
            } catch (e) {
              dispatch(
                addNotification({
                  message: e instanceof Error ? e.message : t('unknownError'),
                  type: 'error',
                }),
              );
            } finally {
              setLoading(false);
            }
          }}
        >
          {buttonLabel}
        </Button>
      </span>
    </Tooltip>
  );
}
