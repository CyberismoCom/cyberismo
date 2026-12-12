// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { QueryResult } from '@cyberismo/model';

interface ExternalItem {
  key: string;
  title: string;
}

interface Connector {
  name: string;
  displayName: string;
  items: ExternalItem[];
}

/** Groups the flat rows of the connectors query into connectors with their items. */
export function toConnectors(
  results: QueryResult<'connectors'>[],
): Connector[] {
  // Separate connectors from items based on type field
  const connectorsMap = new Map<string, Connector>();
  const items: { connector: string; key: string; title: string }[] = [];

  for (const r of results) {
    if (r.type === 'connector') {
      connectorsMap.set(r.key, {
        name: r.key,
        displayName: r.displayName ?? r.key,
        items: [],
      });
    } else {
      items.push({
        connector: r.connector ?? '',
        key: r.itemKey ?? '',
        title: r.title ?? '',
      });
    }
  }

  // Associate items with their connectors
  for (const item of items) {
    const connector = connectorsMap.get(item.connector);
    if (connector) {
      connector.items.push({
        key: item.key,
        title: item.title,
      });
    }
  }

  return Array.from(connectorsMap.values());
}
