// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { lazy } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LoadOnDemand } from '@/components/LoadOnDemand';
import '@/lib/i18n';
import t from '@/locales/en/translation.json';

describe('LoadOnDemand', () => {
  it('renders the component once it loads', async () => {
    const Loaded = lazy(async () => ({ default: () => <p>loaded</p> }));
    render(
      <LoadOnDemand fallback={<p>loading</p>}>
        <Loaded />
      </LoadOnDemand>,
    );
    expect(await screen.findByText('loaded')).toBeInTheDocument();
  });

  it('says the part could not be loaded when its file fails to download', async () => {
    // React logs the error it catches; keep the test output clean.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Missing = lazy(() =>
      Promise.reject(
        new TypeError('Failed to fetch dynamically imported module'),
      ),
    );
    render(
      <div>
        <p>rest of the page</p>
        <LoadOnDemand fallback={<p>loading</p>}>
          <Missing />
        </LoadOnDemand>
      </div>,
    );
    expect(await screen.findByText(t.loadFailed)).toBeInTheDocument();
    expect(screen.getByText('rest of the page')).toBeInTheDocument();
  });
});
