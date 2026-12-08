// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Notice, NoticeSource } from '@cyberismo/model';

/** The banners, one per source, in the order they are shown. */
const SOURCES: readonly NoticeSource[] = ['host', 'admin'];

/** One banner: the texts of one source. */
export interface NoticeBanner {
  source: NoticeSource;
  texts: string[];
}

/**
 * The banners `notices` make in the project `project`: at most one per
 * source, with the whole instance's texts and then the project's.
 */
export function noticeBanners(
  notices: readonly Notice[],
  project: string | undefined,
): NoticeBanner[] {
  return SOURCES.map((source) => {
    const ofSource = notices.filter((notice) => notice.source === source);
    return {
      source,
      texts: [
        ...ofSource.filter((notice) => notice.project === undefined),
        ...ofSource.filter(
          (notice) =>
            notice.project !== undefined && notice.project === project,
        ),
      ].map((notice) => notice.text),
    };
  }).filter((banner) => banner.texts.length > 0);
}
