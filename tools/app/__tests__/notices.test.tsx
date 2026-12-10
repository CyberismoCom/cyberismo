// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Notice } from '@cyberismo/model';

import { noticeBanners } from '@/lib/notices';

const notices = vi.fn<(project?: string) => { data: Notice[] | undefined }>(
  () => ({ data: undefined }),
);
const params = vi.fn(() => ({}) as Record<string, string | undefined>);

vi.mock('react-router', () => ({ useParams: () => params() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (s: string) => s }),
}));
vi.mock('@/lib/api/notices', () => ({
  useNotices: (project?: string) => notices(project),
}));

import NoticeBanner from '@/components/NoticeBanner';

// As the server gives them for project 'a'.
const NOTICES: Notice[] = [
  { source: 'admin', text: 'Admins say hi' },
  { source: 'host', text: 'A moves', project: 'a' },
  { source: 'host', text: 'Maintenance tonight' },
  { source: 'admin', text: 'A is frozen', project: 'a' },
  { source: 'host', text: 'Upgrade soon' },
];

describe('noticeBanners', () => {
  it('makes one banner per source, the instance texts first', () => {
    expect(noticeBanners(NOTICES)).toEqual([
      {
        source: 'host',
        texts: ['Maintenance tonight', 'Upgrade soon', 'A moves'],
      },
      { source: 'admin', texts: ['Admins say hi', 'A is frozen'] },
    ]);
  });

  it('makes no banner for a source without texts', () => {
    expect(noticeBanners([{ source: 'admin', text: 'x' }])).toEqual([
      { source: 'admin', texts: ['x'] },
    ]);
    expect(noticeBanners([])).toEqual([]);
  });
});

describe('NoticeBanner', () => {
  beforeEach(() => {
    notices.mockReset();
    params.mockReturnValue({ projectPrefix: 'a' });
  });
  afterEach(() => vi.clearAllMocks());

  it("asks outside a project for the instance's notices only", () => {
    params.mockReturnValue({});
    notices.mockReturnValue({ data: [] });
    render(<NoticeBanner />);
    expect(notices).toHaveBeenCalledWith(undefined);
  });

  it('renders nothing without notices', () => {
    notices.mockReturnValue({ data: undefined });
    const { container } = render(<NoticeBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("asks for the project's notices, and shows a banner per source", () => {
    notices.mockReturnValue({ data: NOTICES });
    render(<NoticeBanner />);
    expect(notices).toHaveBeenCalledWith('a');
    const banners = screen.getAllByRole('status');
    expect(banners).toHaveLength(2);
    expect(banners[0]).toHaveTextContent('notices.host');
    expect(banners[0]).toHaveTextContent('A moves');
    expect(banners[1]).toHaveTextContent('Admins say hi');
    expect(banners[1]).toHaveTextContent('A is frozen');
  });
});
