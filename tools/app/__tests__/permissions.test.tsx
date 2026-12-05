// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

import { parseRole, roleSatisfies, UserRole } from '@/lib/auth/roles';
import { useHasMinRole } from '@/lib/auth/usePermissions';
import { Gate } from '@/lib/auth/Gate';

const useUserMock = vi.fn(() => ({ user: null as unknown }));
const projectsMock = vi.fn(() => ({ data: undefined as unknown }));
const paramsMock = vi.fn(() => ({}) as Record<string, string | undefined>);

vi.mock('@/lib/api', () => ({
  useUser: () => useUserMock(),
  useAvailableProjects: () => projectsMock(),
}));

const changeSetMock = vi.fn<
  (id?: string | null) => { data: { updating: boolean } | undefined }
>(() => ({ data: undefined }));

vi.mock('@/lib/api/changesets', () => ({
  useChangeSet: (id?: string | null) => changeSetMock(id),
}));

vi.mock('react-router', () => ({
  useParams: () => paramsMock(),
}));

beforeEach(() => {
  useUserMock.mockReset();
  useUserMock.mockReturnValue({ user: null });
  projectsMock.mockReset();
  projectsMock.mockReturnValue({ data: undefined });
  paramsMock.mockReset();
  paramsMock.mockReturnValue({});
  changeSetMock.mockReset();
  changeSetMock.mockReturnValue({ data: undefined });
});

describe('roleSatisfies', () => {
  it('returns false when user role is null', () => {
    expect(roleSatisfies(null, UserRole.Reader)).toBe(false);
    expect(roleSatisfies(null, UserRole.Editor)).toBe(false);
    expect(roleSatisfies(null, UserRole.Admin)).toBe(false);
  });

  it('enforces the reader < editor < admin hierarchy', () => {
    // Reader satisfies reader only
    expect(roleSatisfies(UserRole.Reader, UserRole.Reader)).toBe(true);
    expect(roleSatisfies(UserRole.Reader, UserRole.Editor)).toBe(false);
    expect(roleSatisfies(UserRole.Reader, UserRole.Admin)).toBe(false);

    // Editor satisfies reader and editor
    expect(roleSatisfies(UserRole.Editor, UserRole.Reader)).toBe(true);
    expect(roleSatisfies(UserRole.Editor, UserRole.Editor)).toBe(true);
    expect(roleSatisfies(UserRole.Editor, UserRole.Admin)).toBe(false);

    // Admin satisfies everything
    expect(roleSatisfies(UserRole.Admin, UserRole.Reader)).toBe(true);
    expect(roleSatisfies(UserRole.Admin, UserRole.Editor)).toBe(true);
    expect(roleSatisfies(UserRole.Admin, UserRole.Admin)).toBe(true);
  });

  it('admin passes for editor minimum', () => {
    expect(roleSatisfies(UserRole.Admin, UserRole.Editor)).toBe(true);
  });

  it('reader fails for editor minimum', () => {
    expect(roleSatisfies(UserRole.Reader, UserRole.Editor)).toBe(false);
  });
});

describe('parseRole', () => {
  it('parses known role strings', () => {
    expect(parseRole('reader')).toBe(UserRole.Reader);
    expect(parseRole('editor')).toBe(UserRole.Editor);
    expect(parseRole('admin')).toBe(UserRole.Admin);
  });

  it('returns null for unknown strings', () => {
    expect(parseRole('superuser')).toBeNull();
    expect(parseRole('owner')).toBeNull();
    expect(parseRole('')).toBeNull();
  });

  it('returns null for null and undefined', () => {
    expect(parseRole(null)).toBeNull();
    expect(parseRole(undefined)).toBeNull();
  });

  it('is case-insensitive', () => {
    expect(parseRole('READER')).toBe(UserRole.Reader);
    expect(parseRole('Editor')).toBe(UserRole.Editor);
    expect(parseRole('ADMIN')).toBe(UserRole.Admin);
    expect(parseRole('aDmIn')).toBe(UserRole.Admin);
  });
});

function Probe({
  role,
  ignoreUpdating,
}: {
  role: UserRole;
  ignoreUpdating?: boolean;
}) {
  const allowed = useHasMinRole(role, { ignoreUpdating });
  return <span>{allowed ? 'yes' : 'no'}</span>;
}

function renderProbe(role: UserRole, ignoreUpdating?: boolean) {
  const { unmount } = render(
    <Probe role={role} ignoreUpdating={ignoreUpdating} />,
  );
  const text = screen.getByText(/^(yes|no)$/).textContent;
  unmount();
  return text === 'yes';
}

describe('useHasMinRole', () => {
  it('treats a synthetic reader user (static mode) as reader-only', () => {
    useUserMock.mockReturnValue({
      user: { id: 'static-reader', email: '', name: '', role: 'reader' },
    });

    expect(renderProbe(UserRole.Reader)).toBe(true);
    expect(renderProbe(UserRole.Editor)).toBe(false);
    expect(renderProbe(UserRole.Admin)).toBe(false);
  });

  it('returns false when user is null', () => {
    useUserMock.mockReturnValue({ user: null });

    expect(renderProbe(UserRole.Reader)).toBe(false);
    expect(renderProbe(UserRole.Editor)).toBe(false);
    expect(renderProbe(UserRole.Admin)).toBe(false);
  });

  it('handles a reader user correctly', () => {
    useUserMock.mockReturnValue({
      user: { id: '1', email: 'a@b', name: 'A', role: 'reader' },
    });

    expect(renderProbe(UserRole.Reader)).toBe(true);
    expect(renderProbe(UserRole.Editor)).toBe(false);
    expect(renderProbe(UserRole.Admin)).toBe(false);
  });

  it('handles an editor user correctly', () => {
    useUserMock.mockReturnValue({
      user: { id: '1', email: 'a@b', name: 'A', role: 'editor' },
    });

    expect(renderProbe(UserRole.Reader)).toBe(true);
    expect(renderProbe(UserRole.Editor)).toBe(true);
    expect(renderProbe(UserRole.Admin)).toBe(false);
  });

  it('handles an admin user correctly', () => {
    useUserMock.mockReturnValue({
      user: { id: '1', email: 'a@b', name: 'A', role: 'admin' },
    });

    expect(renderProbe(UserRole.Reader)).toBe(true);
    expect(renderProbe(UserRole.Editor)).toBe(true);
    expect(renderProbe(UserRole.Admin)).toBe(true);
  });

  it('caps a non-admin to reader in a read-only project', () => {
    useUserMock.mockReturnValue({ user: { role: 'editor' } });
    paramsMock.mockReturnValue({ projectPrefix: 'frozen' });
    projectsMock.mockReturnValue({
      data: { projects: [{ prefix: 'frozen', readOnly: true }] },
    });
    expect(renderProbe(UserRole.Editor)).toBe(false);
    expect(renderProbe(UserRole.Reader)).toBe(true);
  });

  it('leaves an admin editing a read-only project', () => {
    useUserMock.mockReturnValue({ user: { role: 'admin' } });
    paramsMock.mockReturnValue({ projectPrefix: 'frozen' });
    projectsMock.mockReturnValue({
      data: { projects: [{ prefix: 'frozen', readOnly: true }] },
    });
    expect(renderProbe(UserRole.Editor)).toBe(true);
  });

  it('gives a user with a role it does not know the reader role in a read-only project', () => {
    useUserMock.mockReturnValue({ user: { role: 'connector' } });
    paramsMock.mockReturnValue({ projectPrefix: 'frozen' });
    projectsMock.mockReturnValue({
      data: { projects: [{ prefix: 'frozen', readOnly: true }] },
    });
    expect(renderProbe(UserRole.Reader)).toBe(true);
    expect(renderProbe(UserRole.Editor)).toBe(false);
  });

  it('does not cap in a project that is not read-only', () => {
    useUserMock.mockReturnValue({ user: { role: 'editor' } });
    paramsMock.mockReturnValue({ projectPrefix: 'open' });
    projectsMock.mockReturnValue({
      data: { projects: [{ prefix: 'open', readOnly: false }] },
    });
    expect(renderProbe(UserRole.Editor)).toBe(true);
  });
});

describe('useHasMinRole in a changeset that updates', () => {
  it('caps everyone to reader while the update runs', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'TST', changeSetId: 'cs1' });
    changeSetMock.mockReturnValue({ data: { updating: true } });
    useUserMock.mockReturnValue({ user: { role: 'admin' } });
    expect(renderProbe(UserRole.Editor)).toBe(false);
    expect(renderProbe(UserRole.Reader)).toBe(true);
  });

  it('leaves editing alone when no update runs', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'TST', changeSetId: 'cs1' });
    changeSetMock.mockReturnValue({ data: { updating: false } });
    useUserMock.mockReturnValue({ user: { role: 'editor' } });
    expect(renderProbe(UserRole.Editor)).toBe(true);
  });

  it('leaves the role alone for what does not write to the changeset', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'TST', changeSetId: 'cs1' });
    changeSetMock.mockReturnValue({ data: { updating: true } });
    useUserMock.mockReturnValue({ user: { role: 'editor' } });
    expect(renderProbe(UserRole.Editor, true)).toBe(true);
  });

  it('keeps the cap of a read-only project for what does not write to the changeset', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'frozen', changeSetId: 'cs1' });
    projectsMock.mockReturnValue({
      data: { projects: [{ prefix: 'frozen', readOnly: true }] },
    });
    changeSetMock.mockReturnValue({ data: { updating: true } });
    useUserMock.mockReturnValue({ user: { role: 'editor' } });
    expect(renderProbe(UserRole.Editor, true)).toBe(false);
  });

  it('gives no role to a user without one', () => {
    paramsMock.mockReturnValue({ projectPrefix: 'TST', changeSetId: 'cs1' });
    changeSetMock.mockReturnValue({ data: { updating: true } });
    useUserMock.mockReturnValue({ user: { role: 'unknown' } });
    expect(renderProbe(UserRole.Reader)).toBe(false);
  });
});

describe('<Gate>', () => {
  it('renders children when role is satisfied', () => {
    useUserMock.mockReturnValue({
      user: { id: '1', email: 'a@b', name: 'A', role: 'editor' },
    });

    render(
      <Gate minRole={UserRole.Editor} fallback={<span>blocked</span>}>
        <span>allowed</span>
      </Gate>,
    );

    expect(screen.getByText('allowed')).toBeInTheDocument();
    expect(screen.queryByText('blocked')).not.toBeInTheDocument();
  });

  it('renders fallback when role is not satisfied', () => {
    useUserMock.mockReturnValue({
      user: { id: '1', email: 'a@b', name: 'A', role: 'reader' },
    });

    render(
      <Gate minRole={UserRole.Editor} fallback={<span>blocked</span>}>
        <span>allowed</span>
      </Gate>,
    );

    expect(screen.queryByText('allowed')).not.toBeInTheDocument();
    expect(screen.getByText('blocked')).toBeInTheDocument();
  });

  it('renders nothing when no fallback is provided and role is not satisfied', () => {
    useUserMock.mockReturnValue({
      user: { id: '1', email: 'a@b', name: 'A', role: 'reader' },
    });

    const { container } = render(
      <Gate minRole={UserRole.Admin}>
        <span>allowed</span>
      </Gate>,
    );

    expect(screen.queryByText('allowed')).not.toBeInTheDocument();
    expect(container).toBeEmptyDOMElement();
  });
});
