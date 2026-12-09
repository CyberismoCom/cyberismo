// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { createRef, forwardRef, useEffect, useImperativeHandle } from 'react';
import { render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { CardAttachment } from '@cyberismo/model';
import type { EditorView } from '@codemirror/view';

const insertAttachment = vi.fn();

// Stands in for the editor chunk: reports a view once it mounts, as
// CodeMirror does.
vi.mock('@/components/code-editor/asciiDocEditing', () => ({
  AsciiDocEditor: forwardRef<
    { insertAttachment: (a: CardAttachment) => void },
    { onViewChange?: (view: EditorView | null) => void }
  >(function FakeEditor({ onViewChange }, ref) {
    useImperativeHandle(ref, () => ({ insertAttachment }), []);
    useEffect(() => {
      onViewChange?.({} as EditorView);
    }, [onViewChange]);
    return null;
  }),
  AsciiDocToolbar: () => null,
}));

import {
  AsciiDocEditor,
  type AsciiDocEditorHandle,
} from '@/components/code-editor';

const attachment = {
  fileName: 'diagram.png',
  mimeType: 'image/png',
} as CardAttachment;

describe('AsciiDocEditor while its chunk loads', () => {
  it('inserts an attachment given before the editor mounted once it has', async () => {
    const ref = createRef<AsciiDocEditorHandle>();
    render(
      <AsciiDocEditor
        ref={ref}
        value=""
        onChange={() => {}}
        cardKey="test_1"
        attachments={[attachment]}
        onSave={() => {}}
      />,
    );

    ref.current!.insertAttachment(attachment);
    expect(insertAttachment).not.toHaveBeenCalled();

    await waitFor(() =>
      expect(insertAttachment).toHaveBeenCalledExactlyOnceWith(attachment),
    );
  });
});
