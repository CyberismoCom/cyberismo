// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Notice } from '@cyberismo/model';

/** One banner: the texts of the notices from one sender. */
export interface NoticeBanner {
  /** The label the host gave; unset for notices with none. */
  from?: string;
  texts: string[];
}

/**
 * The banners `notices` make: one per sender, in the order each first
 * appears, with the whole instance's texts and then the project's.
 */
export function noticeBanners(notices: readonly Notice[]): NoticeBanner[] {
  const ordered = [
    ...notices.filter((notice) => notice.project === undefined),
    ...notices.filter((notice) => notice.project !== undefined),
  ];
  const banners = new Map<string | undefined, NoticeBanner>();
  for (const notice of notices) {
    if (!banners.has(notice.from)) {
      banners.set(notice.from, { from: notice.from, texts: [] });
    }
  }
  for (const notice of ordered)
    banners.get(notice.from)!.texts.push(notice.text);
  return [...banners.values()];
}
