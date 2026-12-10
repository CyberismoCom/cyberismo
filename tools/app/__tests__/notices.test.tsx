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
vi.mock('@/lib/api/notices', () => ({
  useNotices: (project?: string) => notices(project),
}));

import NoticeBanner from '@/components/NoticeBanner';

// As the server gives them for project 'a'.
const NOTICES: Notice[] = [
  { from: 'Cyberismo', text: 'Maintenance tonight' },
  { from: 'Administrator', text: 'Admins say hi' },
  { from: 'Cyberismo', text: 'A moves', project: 'a' },
  { from: 'Administrator', text: 'A is frozen', project: 'a' },
  { from: 'Cyberismo', text: 'Upgrade soon' },
];

describe('noticeBanners', () => {
  it('makes one banner per sender, the instance texts first', () => {
    expect(noticeBanners(NOTICES)).toEqual([
      {
        from: 'Cyberismo',
        texts: ['Maintenance tonight', 'Upgrade soon', 'A moves'],
      },
      { from: 'Administrator', texts: ['Admins say hi', 'A is frozen'] },
    ]);
  });

  it('puts the notices without a label in a banner of their own', () => {
    expect(
      noticeBanners([
        { text: 'x' },
        { from: 'Host', text: 'y' },
        { text: 'z' },
      ]),
    ).toEqual([
      { from: undefined, texts: ['x', 'z'] },
      { from: 'Host', texts: ['y'] },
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

  it("asks for the project's notices, and shows a banner per sender, labelled as the host says", () => {
    notices.mockReturnValue({ data: NOTICES });
    render(<NoticeBanner />);
    expect(notices).toHaveBeenCalledWith('a');
    const banners = screen.getAllByRole('status');
    expect(banners).toHaveLength(2);
    expect(banners[0]).toHaveTextContent('Cyberismo');
    expect(banners[0]).toHaveTextContent('A moves');
    expect(banners[1]).toHaveTextContent('Administrator');
    expect(banners[1]).toHaveTextContent('A is frozen');
  });

  it('shows a notice without a label as its text alone', () => {
    notices.mockReturnValue({ data: [{ text: 'Just this' }] });
    render(<NoticeBanner />);
    expect(screen.getByRole('status').textContent).toBe('Just this');
  });
});
