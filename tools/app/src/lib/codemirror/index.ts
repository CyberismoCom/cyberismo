// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useMemo, useRef, type DragEvent } from 'react';
import type { EditorView } from '@uiw/react-codemirror';
import { keymap, type KeyBinding } from '@codemirror/view';
import { Compartment, Prec, type Extension } from '@codemirror/state';
import { projectApiPaths } from '../swr';
import type { CardAttachment } from '@cyberismo/model';
import type { Document, Section } from '@asciidoctor/core';

/**
 * Counts the number of empty lines in the codemirror editor in the given direction
 * @param editorView CodeMirror editor, can be obtained from the `useCodeMirror` hook or useRef
 * @param direction The direction to count the empty lines, either 'up' or 'down'
 * @param pos The position to start counting from
 * @param countSelf Whether to count the current line if it is empty.
 * @param maxCount The maximum number of empty lines to count
 * @returns The number of empty lines in the given direction
 */
export function countEmptyLines(
  editorView: EditorView,
  direction: 'up' | 'down',
  pos: number,
  countSelf: boolean = false,
  maxCount: number = 1,
) {
  const currentLine = editorView.state.doc.lineAt(pos);

  const lineNumber = currentLine.number;

  const current = currentLine.length === 0 && countSelf ? 1 : 0;

  if (lineNumber === 1 && direction === 'up') {
    return current;
  }

  if (lineNumber === editorView.state.doc.lines && direction === 'down') {
    return current;
  }

  // if the current line is not empty and we are moving up, or if the current line is not empty and we are moving down
  // then we should return 0
  if (
    (currentLine.length !== 0 &&
      direction === 'up' &&
      !isFirstChar(editorView, pos)) ||
    (currentLine.length !== 0 &&
      direction === 'down' &&
      !isLastChar(editorView, pos))
  ) {
    return 0;
  }

  let count = 0;

  let line = editorView.state.doc.line(
    currentLine.number + (direction === 'up' ? -1 : 1),
  );
  while (line.length === 0 && count < maxCount) {
    count++;

    if (
      (direction === 'up' && line.number === 1) ||
      (direction === 'down' && line.number === editorView.state.doc.lines)
    ) {
      break;
    }
    line = editorView.state.doc.line(
      line.number + (direction === 'up' ? -1 : 1),
    );
  }
  return countSelf && count !== maxCount ? count + current : count;
}

/**
 * Checks if the character at the given position is the given character
 * @param view CodeMirror editor, can be obtained from the `useCodeMirror` hook or useRef
 * @param char The character to check for
 * @param position The position to check
 * @returns True if the character at the given position is the given character and false otherwise
 */
export function hasCharAt(view: EditorView, char: string, position: number) {
  const line = view.state.doc.lineAt(position);
  return line.text[position - line.from] === char;
}

/**
 * Returns true if the given position is the first character in the line
 * @param view CodeMirror editor, can be obtained from the `useCodeMirror` hook or useRef
 * @param position The position to check
 * @returns True if the given position is the first character in the line and false otherwise
 */
export function isFirstChar(view: EditorView, position: number) {
  const line = view.state.doc.lineAt(position);
  return position === line.from;
}

/**
 * Returns true if the given position is the last character in the line
 * @param view CodeMirror editor, can be obtained from the `useCodeMirror` hook or useRef
 * @param position The position to check
 * @returns True if the given position is the last character in the line and false otherwise
 */
export function isLastChar(view: EditorView, position: number) {
  const line = view.state.doc.lineAt(position);
  return position === line.to;
}

/**
 * Adds an attachment to the codemirror editor at the given position.
 * Images are added as images and other types of files are added as links.
 * @param editor The codemirror editor view
 * @param attachment The attachment to add
 * @param cardKey The key of the card that the attachment belongs to
 */
export function addAttachment(
  editor: EditorView,
  { fileName, mimeType }: CardAttachment,
  cardKey: string,
  projectPrefix?: string,
) {
  const apiPaths = projectApiPaths(projectPrefix);
  const target = editor.state.selection.main.to;

  if (mimeType?.startsWith('image')) {
    const newLinesBefore = countEmptyLines(editor, 'up', target, true, 2);

    const hasNewLineAfter = countEmptyLines(editor, 'down', target, true, 1);
    // image requires empty lines before and after
    editor.dispatch({
      changes: {
        from: target,
        insert: `${'\n'.repeat(2 - newLinesBefore)}{{#image}}"fileName": "${fileName}"{{/image}}${hasNewLineAfter ? '' : '\n'}`,
      },
    });
  } else {
    // adds a space before and after the link if there is a character before or after the cursor
    editor.dispatch({
      changes: {
        from: target,
        insert: `${isFirstChar(editor, target) || hasCharAt(editor, ' ', target - 1) ? '' : '\n'}link:${encodeURI(apiPaths.attachment(cardKey, fileName))}["${fileName}",window=_blank]${isLastChar(editor, target) || hasCharAt(editor, ' ', target) ? '' : '\n'}`,
      },
    });
  }
}

/**
 * Marks the editor as a drop target for attachments dragged from the
 * attachment panel. Browsers fire `drop` only where `dragover` was cancelled;
 * Firefox does not accept a `text/uri-list` drag on a contenteditable without it.
 * @param event The drag event from CodeMirror's onDragOver prop
 */
export function handleAttachmentDragOver(event: DragEvent<HTMLDivElement>) {
  if (!event.dataTransfer.types.includes('text/uri-list')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
}

/**
 * Handles a drag-and-drop event whose payload is an attachment URL coming
 * from the attachment panel. Inserts the matching attachment into the editor
 * at the position closest to the drop coordinates.
 * @param event The drag event from CodeMirror's onDrop prop
 * @param view The CodeMirror editor view
 * @param editor The CodeMirror editor DOM element (used for focus)
 * @param attachments The card's attachments to look up by file name
 * @param cardKey The key of the card the attachments belong to
 */
export function handleAttachmentDrop(
  event: DragEvent<HTMLDivElement>,
  view: EditorView | null,
  editor: HTMLDivElement | null,
  attachments: CardAttachment[] | undefined,
  cardKey: string,
) {
  event.preventDefault();
  // Chrome lists text/plain first, so look the type up rather than items[0].
  const uri = event.dataTransfer.getData('text/uri-list');
  if (!uri) return;

  let decodedURI: string;
  try {
    decodedURI = decodeURI(uri);
  } catch {
    return;
  }

  const attachment = attachments?.find((a) => decodedURI.includes(a.fileName));
  if (!attachment || !view || !editor) return;

  editor.focus();
  const dropPosition =
    view.posAtCoords({ x: event.pageX, y: event.pageY }) ?? 0;
  view.dispatch({
    selection: { anchor: dropPosition, head: dropPosition },
  });
  addAttachment(view, attachment, cardKey);
}

/**
 * Tries to locate title of the section being viewed
 * @param view Codemirror editorview instance
 * @param editor HTML Element of codemirror
 * @param doc A parsed asciidoc document
 * @returns Id of the section title if found, otherwise null
 */
export function findCurrentTitleFromADoc(
  view: EditorView,
  editor: HTMLDivElement,
  doc: Document,
) {
  const rect = editor.getBoundingClientRect();

  const pos = view.posAtCoords({
    x: rect.top,
    y: rect.left,
  });

  if (!pos) return null;

  const line = view.state.doc.lineAt(pos);
  // go lines backwards until we find a title
  let title = null;
  for (let i = line.number; i > 0; i--) {
    const line = view.state.doc.line(i);
    // tries to find asciidoc title
    const parsedTitle = line.text.match(/^=+\s*(.*)/);
    if (!parsedTitle || parsedTitle.length < 2) continue;

    // try to match the given title by name
    // We need to trim the end, because asciidoctor also does that
    const section = findSection(doc, parsedTitle[1].trimEnd(), 'name');
    if (section) {
      title = section.getId();
      break;
    }
  }
  return title;
}

/**
 * Finds a section from a document either by title name or id
 * @param doc asciidoc that is being searched
 * @param sectionIdentifier either name or id of the section depending on the 'by' parameter
 * @param by if id, will search by id, otherwise by name. id is the default
 * @returns
 */
export function findSection(
  doc: Document,
  sectionIdentifier: string,
  by: 'id' | 'name' = 'id',
) {
  // v4 types return AbstractBlock[]; document sections are Sections at runtime
  const sections = doc.getSections() as Section[];
  return findSectionRecursive(sections, sectionIdentifier, by);
}

function findSectionRecursive(
  sections: Section[],
  sectionIdentifier: string,
  by: 'id' | 'name',
): Section | null {
  for (const section of sections) {
    if (
      (by === 'id' ? section.getId() : section.getName()) === sectionIdentifier
    ) {
      return section;
    }
    const found = findSectionRecursive(
      section.getSections() as Section[],
      sectionIdentifier,
      by,
    );
    if (found) {
      return found;
    }
  }
  return null;
}

/**
 * A high-precedence CodeMirror keymap that saves on Cmd/Ctrl+S or
 * Cmd/Ctrl+Enter, and (when `onCancel` is given) cancels on Escape. `Mod-`
 * resolves to Cmd on macOS and Ctrl elsewhere. Callers handle any
 * dirty/editable gating inside the callbacks.
 */
export function saveKeymap(
  onSave: () => void,
  onCancel?: () => void,
): Extension {
  const bindings: KeyBinding[] = [
    { key: 'Mod-s', preventDefault: true, run: () => (onSave(), true) },
    { key: 'Mod-Enter', preventDefault: true, run: () => (onSave(), true) },
  ];
  if (onCancel) {
    bindings.push({
      key: 'Escape',
      preventDefault: true,
      run: () => (onCancel(), true),
    });
  }
  return Prec.highest(keymap.of(bindings));
}

/**
 * Hook that returns a CodeMirror extension wiring the save keymap (see
 * {@link saveKeymap}) to the given editor view. The keymap lives in a
 * Compartment and is reconfigured when the view (re)mounts; the latest
 * handlers and `canSave` flag are read through a ref, so a changing `onSave`
 * identity doesn't reconfigure the editor on every keystroke.
 */
export function useSaveKeymap(
  view: EditorView | null,
  opts: { onSave: () => void; onCancel?: () => void; canSave?: boolean },
): Extension {
  const optsRef = useRef(opts);
  useEffect(() => {
    optsRef.current = opts;
  });
  const compartment = useMemo(() => new Compartment(), []);
  useEffect(() => {
    if (!view) return;
    view.dispatch({
      effects: compartment.reconfigure(
        saveKeymap(
          () => {
            const { onSave, canSave = true } = optsRef.current;
            if (canSave) onSave();
          },
          optsRef.current.onCancel
            ? () => optsRef.current.onCancel?.()
            : undefined,
        ),
      ),
    });
  }, [view, compartment]);
  return useMemo(() => compartment.of([]), [compartment]);
}

export * from './actions';
