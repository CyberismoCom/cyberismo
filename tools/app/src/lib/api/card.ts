// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useSWRHook } from './common';
import { downloadBlob } from '@/lib/utils';
import { ApiCallError, callApi, projectApiPaths } from '../swr';
import { cardFetcher } from './card-batch';

import type { SWRConfiguration } from 'swr';
import { mutate } from 'swr';
import type { CardView } from './types';
import type { MetadataValue } from '../definitions';
import { useAppDispatch, useUpdating } from '../hooks';
import { cardDeleted } from '../actions';
import { createLink, removeLink, updateLink } from './actions';
import type {
  ActionResult,
  LinkDirection,
  Card,
  QueryResult,
  RenderedCardContent,
} from '@cyberismo/model';
import type { CardAction } from './action-types';
import { setRecentlyCreated } from '../slices/card';
import { addNotification, removeNotification } from '../slices/notifications';
import { useTranslation } from 'react-i18next';

const useCardData = (
  key: string | null,
  options?: SWRConfiguration,
  projectPrefix?: string,
) => {
  const apiPaths = projectApiPaths(projectPrefix);
  const {
    // TODO: get rid of these functions from useSWRHook
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    callUpdate: _callUpdate,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    isUpdating: _isUpdating,
    ...rest
  } = useSWRHook(key ? apiPaths.card(key) : null, 'card', null, {
    fetcher: cardFetcher,
    ...options,
  });

  return rest;
};

export type CardData = ReturnType<typeof useCardData>;

export const useCardContent = (
  key: string | null,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  useSWRHook(
    key ? projectApiPaths(projectPrefix).cardContent(key) : null,
    'cardContent',
    null,
    options,
  );

export const useCardSource = (
  key: string | null,
  options?: SWRConfiguration,
  projectPrefix?: string,
) =>
  useSWRHook(
    key ? projectApiPaths(projectPrefix).cardSource(key) : null,
    'cardSource',
    null,
    options,
  );

/** Joins the three card reads into what the card view renders. */
export function toCardView(
  data: QueryResult<'card'> | null,
  content: RenderedCardContent | null,
  source: Card | null,
): CardView | null {
  return data && content && source
    ? {
        ...data,
        adocContent: content.adocContent,
        parts: content.parts,
        rawContent: source.content ?? '',
        attachments: source.attachments,
      }
    : null;
}

export const useCardMutations = (
  key: string | null,
  projectPrefix?: string,
) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const apiPaths = projectApiPaths(projectPrefix);

  // since writes and reads are separate, we can use apiPath.card here
  const swrKey = key ? apiPaths.card(key) : null;
  const { isUpdating, call } = useUpdating(swrKey);

  return {
    isUpdating: (action?: CardAction) => isUpdating(action),
    updateContent: async (content: string) =>
      (key && (await call(() => editCardContent(key, content), 'update'))) ||
      null,
    updateField: async (field: string, value: MetadataValue) =>
      (key && (await call(() => editCardField(key, field, value), 'update'))) ||
      null,
    deleteCard: async () => {
      if (!key) return;
      try {
        await call(() => deleteCard(key), 'delete');
        dispatch(cardDeleted(key));
        dispatch(
          addNotification({
            message: t('deleteCardSuccess'),
            type: 'success',
          }),
        );
        return true;
      } catch (error) {
        dispatch(
          addNotification({
            message: error instanceof Error ? error.message : '',
            type: 'error',
          }),
        );
        return false;
      }
    },
    createCard: async (template: string, parentKey?: string) => {
      const result = await call(() =>
        createCard(parentKey ?? key ?? 'root', template),
      );
      dispatch(setRecentlyCreated(result.map((card) => card.key)));
      return result;
    },
    runAction: async (programs: string[]) => {
      if (!key) return null;
      const result = await call(
        () => runAction(key, programs, projectPrefix),
        'action',
      );
      if (result.created.length > 0) {
        dispatch(setRecentlyCreated(result.created.map((card) => card.key)));
      }
      return result;
    },
    moveCard: async (parent: string, index?: number) =>
      key && (await call(() => moveCard(key, parent, index), 'move')),

    updateWorkFlowState: async (transition: string) =>
      (key &&
        (await call(() => transitionCard(key, transition), 'updateState'))) ||
      null,
    createLink: async (
      target: string,
      type: string,
      linkDescription?: string,
      direction: LinkDirection = 'outbound',
    ) =>
      (key &&
        (await call(
          () =>
            createLink(key, target, type, linkDescription, direction).then(() =>
              revalidateMountedCards(projectPrefix),
            ),
          'createLink',
        ))) ||
      null,
    deleteLink: async (
      target: string,
      direction: LinkDirection,
      linkType: string,
      linkDescription?: string,
    ) =>
      (key &&
        (await call(
          () =>
            removeLink(key, target, linkType, linkDescription, direction).then(
              () => revalidateMountedCards(projectPrefix),
            ),
          'deleteLink',
        ))) ||
      null,
    editLink: async (
      target: string,
      direction: LinkDirection,
      linkType: string,
      previousLinkType: string,
      previousCardKey: string,
      previousDirection: LinkDirection,
      linkDescription?: string,
      previousLinkDescription?: string,
    ) => {
      return (
        (key &&
          (await call(() => {
            return updateLink(
              key,
              target,
              linkType,
              direction,
              previousCardKey,
              previousLinkType || linkType,
              previousDirection,
              linkDescription,
              previousLinkDescription,
            ).then(() => revalidateMountedCards(projectPrefix));
          }, 'editLink'))) ||
        null
      );
    },
  };
};

export const useCardExport = (projectPrefix?: string) => {
  const dispatch = useAppDispatch();
  return {
    exportCard: (params: ExportCardParams) =>
      exportCard(params, dispatch, projectPrefix),
  };
};

export const useCard = (key: string | null, options?: SWRConfiguration) => {
  const cardData = useCardData(key, options);
  const mutations = useCardMutations(key);
  // TODO: Separate read from write methods
  // This function is just for compatibility

  return { ...cardData, ...mutations };
};

/**
 * Refetches every mounted card's data, rendered content and source. Every
 * card write calls it, and so does a remote write: a write to one card can
 * change any card's calculated values, links or the content that shows them,
 * in either direction between the page's card and the cards it shows.
 */
export function revalidateMountedCards(projectPrefix?: string) {
  const cardsBase = `${projectApiPaths(projectPrefix).cards()}/`;
  return mutate((key) => {
    if (typeof key !== 'string' || !key.startsWith(cardsBase)) return false;
    const [, ...rest] = key.slice(cardsBase.length).split('/');
    return (
      rest.length === 0 ||
      (rest.length === 1 && (rest[0] === 'content' || rest[0] === 'source'))
    );
  });
}

// Writes to a card answer with no body. The card's data and body, its place
// in the trees and the trees' columns may have changed, so they are refetched.
// Resolves once the mounted cards are refetched: editors leave edit mode on
// resolve and must show the new values by then. The trees are not waited for.
async function writeCard(
  url: string,
  method: 'PUT' | 'PATCH' | 'POST',
  body: object,
  projectPrefix?: string,
) {
  const apiPaths = projectApiPaths(projectPrefix);
  await callApi(url, method, body);

  // Includes this card's data, content and source.
  const refetch = revalidateMountedCards(projectPrefix);

  mutate(apiPaths.tree());
  // Template-card moves/ranks also affect the configuration tree.
  mutate(apiPaths.resourceTree());
  await refetch;
}

export async function editCardContent(
  key: string,
  content: string,
  projectPrefix?: string,
) {
  const url = projectApiPaths(projectPrefix).cardContent(key);
  await writeCard(url, 'PUT', { content }, projectPrefix);
}

export async function editCardField(
  key: string,
  field: string,
  value: MetadataValue,
  projectPrefix?: string,
) {
  const url = projectApiPaths(projectPrefix).cardFields(key);
  await writeCard(url, 'PATCH', { field, value }, projectPrefix);
}

export async function transitionCard(
  key: string,
  transition: string,
  projectPrefix?: string,
) {
  const url = projectApiPaths(projectPrefix).cardTransition(key);
  await writeCard(url, 'POST', { transition }, projectPrefix);
}

/**
 * Moves a card under `parent` ('root' for the root of its own container),
 * at `index` among its new siblings; last without one.
 */
export async function moveCard(
  key: string,
  parent: string,
  index?: number,
  projectPrefix?: string,
) {
  const url = projectApiPaths(projectPrefix).cardMove(key);
  await writeCard(url, 'POST', { parent, index }, projectPrefix);
}

export async function deleteCard(key: string, projectPrefix?: string) {
  const apiPaths = projectApiPaths(projectPrefix);
  const swrKey = apiPaths.card(key);
  await callApi(swrKey, 'DELETE');

  mutate(swrKey, undefined, false);
  mutate(apiPaths.cardContent(key), undefined, false);
  mutate(apiPaths.cardSource(key), undefined, false);
  // The deleted card's parent and linked cards can show values from it.
  void revalidateMountedCards(projectPrefix);

  mutate(apiPaths.tree());
  // Template-card deletes also affect the configuration tree.
  mutate(apiPaths.resourceTree());
}

export async function createCard(
  parentKey: string,
  template: string,
  projectPrefix?: string,
): Promise<Card[]> {
  const apiPaths = projectApiPaths(projectPrefix);
  const result = await callApi<Card[]>(apiPaths.card(parentKey), 'POST', {
    template,
  });

  // The parent can show values calculated from its children.
  void revalidateMountedCards(projectPrefix);
  mutate(apiPaths.tree());

  return result;
}

/**
 * Thrown when an action's request or its answer was lost: the action may have
 * run. `refreshed` tells whether the view was refreshed afterwards.
 */
export class ActionLostError extends Error {
  constructor(readonly refreshed: boolean) {
    super('The action request or its answer was lost');
    this.name = 'ActionLostError';
  }
}

/**
 * Runs an action's programs on a card, then refetches the tree and every
 * mounted card: an action can change any card. Also after a failure, which
 * without autocommit leaves the changes made before it.
 * @throws ApiCallError when the server answers with an error
 * @throws ActionLostError when no answer arrives
 */
export async function runAction(
  cardKey: string,
  programs: string[],
  projectPrefix?: string,
): Promise<ActionResult> {
  const apiPaths = projectApiPaths(projectPrefix);
  const refresh = () => {
    mutate(apiPaths.tree());
    return revalidateMountedCards(projectPrefix);
  };
  let result: ActionResult;
  try {
    result = await callApi<ActionResult>(apiPaths.cardAction(cardKey), 'POST', {
      programs,
    });
  } catch (error) {
    if (error instanceof ApiCallError) {
      await refresh();
      throw error;
    }
    // Refetch only if the server answers now, so a failed refetch adds no
    // second message of its own.
    const reachable = await callApi(apiPaths.card(cardKey), 'GET').then(
      () => true,
      () => false,
    );
    if (reachable) await refresh();
    throw new ActionLostError(reachable);
  }
  await refresh();
  return result;
}

type ExportCardParams = {
  cardKey: string;
  title: string;
  name: string;
  exportChildCards: boolean;
  includeHidden: boolean;
  showMetadata: boolean;
  tocLevels: number;
  version?: string;
  revremark?: string;
};
async function exportCard(
  {
    cardKey,
    title,
    exportChildCards,
    includeHidden,
    showMetadata,
    tocLevels,
    name,
    version,
    revremark,
  }: ExportCardParams,
  dispatch: ReturnType<typeof useAppDispatch>,
  projectPrefix?: string,
) {
  const apiPaths = projectApiPaths(projectPrefix);
  const progressNotification = dispatch(
    addNotification({
      message: `Exporting ${title} to PDF...`,
      type: 'info',
      disableAutoClose: true,
    }),
  );
  try {
    const blob = await callApi<Blob>(
      apiPaths.exportCard(),
      'POST',
      {
        cardKey,
        title,
        exportChildCards,
        includeHidden,
        showMetadata,
        tocLevels,
        name,
        ...(version && { version }),
        ...(revremark && { revremark }),
      },
      { responseType: 'blob' },
    );
    downloadBlob(blob, `${name}.pdf`);
    dispatch(removeNotification(progressNotification.payload.id));
    dispatch(
      addNotification({
        message: `Successfully exported card to PDF (${name}.pdf)`,
        type: 'success',
      }),
    );
    return true;
  } catch (error) {
    dispatch(removeNotification(progressNotification.payload.id));
    dispatch(
      addNotification({
        message: error instanceof Error ? error.message : '',
        type: 'error',
      }),
    );
    return false;
  }
}
