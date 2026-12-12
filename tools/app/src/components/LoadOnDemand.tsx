// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Component, Suspense, type ReactNode } from 'react';
import { Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';

function LoadFailed() {
  const { t } = useTranslation();
  return (
    <Typography level="body-sm" color="danger">
      {t('loadFailed')}
    </Typography>
  );
}

class LoadErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? <LoadFailed /> : this.props.children;
  }
}

/**
 * Renders a component that `React.lazy` loads. While it loads, shows
 * `fallback`. If its file fails to download, for example because a newer
 * build replaced it, says so in its place instead of failing the page.
 */
export function LoadOnDemand({
  fallback,
  children,
}: {
  fallback: ReactNode;
  children: ReactNode;
}) {
  return (
    <LoadErrorBoundary>
      <Suspense fallback={fallback}>{children}</Suspense>
    </LoadErrorBoundary>
  );
}
