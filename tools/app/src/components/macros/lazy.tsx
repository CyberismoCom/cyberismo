// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { lazy } from 'react';
import { LoadOnDemand } from '@/components/LoadOnDemand';
import type { MermaidProps } from './Mermaid';
import type { VegaProps } from './Vega';

// Mermaid and Vega are large and few cards use them, so they load only when
// a card renders one. Both render nothing until their diagram is ready.
const LazyMermaid = lazy(() => import('./Mermaid'));
const LazyVega = lazy(() => import('./Vega'));

export function Mermaid(props: MermaidProps) {
  return (
    <LoadOnDemand fallback={null}>
      <LazyMermaid {...props} />
    </LoadOnDemand>
  );
}

export function Vega(props: VegaProps) {
  return (
    <LoadOnDemand fallback={null}>
      <LazyVega {...props} />
    </LoadOnDemand>
  );
}
