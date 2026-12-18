// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box } from '@mui/joy';
import type { Highlights } from '@cyberismo/model';
import { getStateColor } from '@/lib/utils';

/**
 * Text with the matched words marked by a soft tint, never by weight, so a
 * title has one weight however much of it matched.
 */
export function Highlighted({
  text,
  highlights,
}: {
  text: string;
  highlights: Highlights;
}) {
  if (!highlights.length) return <>{text}</>;
  const out: React.ReactNode[] = [];
  let at = 0;
  highlights.forEach(([start, end], i) => {
    if (start > at) out.push(text.slice(at, start));
    out.push(
      <Box
        component="mark"
        key={i}
        sx={{
          bgcolor: 'warning.softBg',
          color: 'inherit',
          fontWeight: 'inherit',
          borderRadius: 'sm',
        }}
      >
        {text.slice(start, end)}
      </Box>,
    );
    at = end;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** The key, tinted whole when the words matched it: keys match only whole. */
export function HitKey({ hit }: { hit: { key: string; matched: unknown[] } }) {
  return (
    <Highlighted
      text={hit.key}
      highlights={hit.matched.includes('key') ? [[0, hit.key.length]] : []}
    />
  );
}

/** A dot in the colour of a workflow state category. */
export function StateDot({ category }: { category?: string }) {
  return (
    <Box
      sx={{
        width: 10,
        height: 10,
        borderRadius: '50%',
        bgcolor: getStateColor(category),
        flexShrink: 0,
        border: '1px solid',
        borderColor: 'neutral.outlinedBorder',
      }}
    />
  );
}
