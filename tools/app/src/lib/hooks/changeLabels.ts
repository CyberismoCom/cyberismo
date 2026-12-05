// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useCallback } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useChangeList } from '../api/changesets';
import { useFieldTypes } from '../api/fieldTypes';
import { useTree } from '../api/tree';
import { shortFieldName } from '../changeReview';
import { findCard } from '../utils';

// The fields that every card has, by their translation key: the labels
// that the metadata of a card uses.
const CARD_FIELDS: Record<string, string> = {
  title: 'title',
  cardType: 'cardType',
  workflowState: 'workflowState',
  labels: 'labels',
  templateCardKey: 'templateCard',
  lastTransitioned: 'lastTransitioned',
  createdAt: 'createdAt',
  externalLinks: 'changeset.reviewPage.externalLinks',
};

/**
 * How the changes of a changeset name cards and fields: a card by its
 * title, from the changeset's changes or else from the tree, or by its key
 * when it has none; a field by its label.
 * @param projectPrefix The project; by default, the one the URL is in.
 * @param changeSetId The changeset; by default, the one the URL is in.
 * @param fromProject Whether the tree and the field types are read from the
 *   project, as for a changeset that is closed, whose own are gone.
 */
export function useChangeLabels(
  projectPrefix?: string,
  changeSetId?: string,
  fromProject = false,
): {
  titleOf: (key: string) => string;
  fieldLabel: (name: string) => string;
} {
  const { t } = useTranslation();
  const inUrl = useParams().changeSetId;
  const { data: changes } = useChangeList(
    changeSetId ?? (projectPrefix ? undefined : inUrl),
    undefined,
    projectPrefix,
  );
  const scope = fromProject ? null : undefined;
  const { tree } = useTree(undefined, projectPrefix, scope);
  const { fieldTypes } = useFieldTypes(undefined, projectPrefix, scope);

  const titleOf = useCallback(
    (key: string) =>
      changes?.cards.find((card) => card.key === key)?.title ||
      (tree ? findCard(tree, key)?.title : undefined) ||
      key,
    [changes, tree],
  );

  const fieldLabel = useCallback(
    (name: string) =>
      CARD_FIELDS[name]
        ? t(CARD_FIELDS[name])
        : (fieldTypes?.find((type) => type.name === name)?.displayName ??
          shortFieldName(name)),
    [fieldTypes, t],
  );

  return { titleOf, fieldLabel };
}
