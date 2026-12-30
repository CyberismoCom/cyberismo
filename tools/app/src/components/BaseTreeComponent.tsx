// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useRef, useCallback } from 'react';
import { Link as JoyLink, Stack, Typography } from '@mui/joy';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import type { NodeRendererProps, NodeApi, TreeApi } from 'react-arborist';
import { Tree } from 'react-arborist';
import { Link } from 'react-router';
import { useResizeObserver } from '../lib/hooks';

export interface BaseTreeProps<T> {
  title?: string;
  titleRightSlot?: React.ReactNode;
  linkTo?: string;
  /** When set, renders a back link above the title that calls this handler. */
  onBackClick?: () => void;
  /** Visible label for the back link. Defaults to "Back". */
  backLabel?: string;
  data: T[] | null;
  selectedId?: string | null;
  nodeRenderer: React.ComponentType<
    NodeRendererProps<T> & { onNodeClick?: (node: NodeApi<T>) => void }
  >;
  idAccessor?: string | ((node: T) => string);
  childrenAccessor?: string | ((node: T) => T[]);
  onMove?: (dragIds: string[], parentId: string | null, index: number) => void;
  onNodeClick?: (node: NodeApi<T>) => void;
  openByDefault?: boolean;
}

export function BaseTreeComponent<T>({
  title,
  titleRightSlot,
  linkTo,
  onBackClick,
  backLabel = 'Back',
  data,
  selectedId,
  nodeRenderer: NodeRenderer,
  idAccessor,
  childrenAccessor = 'children',
  onMove,
  onNodeClick,
  openByDefault = false,
}: BaseTreeProps<T>) {
  const treeRef = useRef(null);
  const opened = useRef<{ id: string; openByDefault: boolean } | null>(null);
  const { width, height, ref } = useResizeObserver();
  const { height: titleHeight, ref: titleRef } = useResizeObserver();

  // Undefined until the container has been measured. react-arborist falls back
  // to a 500px viewport when height is missing, so the tree is only rendered
  // once the real height is known — see the effect below.
  const listHeight =
    height === undefined ? undefined : Math.max(0, height - (titleHeight ?? 0));

  useEffect(() => {
    const tree = treeRef.current as unknown as TreeApi<T> | null;
    // Selecting scrolls the node into view, and react-window computes that
    // scroll offset from the height it currently has. Against the 500px
    // fallback it can compute an offset the real (taller) viewport cannot
    // scroll to; the browser clamps the scrollTop assignment, no scroll event
    // fires, and react-window keeps rendering rows for the offset it thinks it
    // has — leaving a blank gap above them. So wait for the measured height.
    if (listHeight === undefined) return;
    // The tree selects `selection` itself, so remember which node has been
    // opened rather than checking whether it is selected.
    // While openByDefault is set, opening a node records nothing because it is
    // already open. So when openByDefault is cleared (for example, when a
    // search is cleared), the parents close again and must be opened again.
    const selectionChanged = opened.current?.id !== selectedId;
    if (
      selectedId &&
      tree &&
      (selectionChanged || opened.current?.openByDefault !== openByDefault)
    ) {
      opened.current = { id: selectedId, openByDefault };
      tree.openParents(selectedId);
      tree.open(selectedId);
      tree.update(tree.props);
      // Only a new selection moves the focus to the tree. Otherwise the focus
      // would leave the search field while the user types.
      tree.select(selectedId, { focus: selectionChanged });
    }
  }, [selectedId, listHeight, openByDefault]);

  const handleMove = useCallback(
    (moveData: {
      dragIds: string[];
      parentId: string | null;
      index: number;
    }) => {
      if (onMove && moveData.dragIds.length === 1) {
        onMove(moveData.dragIds, moveData.parentId, moveData.index);
      }
    },
    [onMove],
  );

  // react-arborist renders `renderNode` as a component, so a new function
  // remounts the contents of every row. A remount between a mousedown and its
  // mouseup loses the click, and one during a drag aborts it. Parents pass new
  // click handlers on every render (for example while a card loads), so call
  // the latest handler through a ref rather than depending on it.
  const onNodeClickRef = useRef(onNodeClick);
  useEffect(() => {
    onNodeClickRef.current = onNodeClick;
  });
  const handleNodeClick = useCallback(
    (node: NodeApi<T>) => onNodeClickRef.current?.(node),
    [],
  );
  const renderNode = useCallback(
    (props: NodeRendererProps<T>) => (
      <NodeRenderer {...props} onNodeClick={handleNodeClick} />
    ),
    [NodeRenderer, handleNodeClick],
  );

  return (
    <Stack
      paddingTop={2}
      paddingLeft={2}
      bgcolor="background.surface"
      height="100%"
      width="100%"
      ref={ref}
    >
      {title && (
        <Stack
          flexWrap="nowrap"
          flexDirection="row"
          justifyContent="space-between"
          alignItems="flex-start"
        >
          <Stack alignItems="flex-start" ref={titleRef}>
            {onBackClick && (
              <JoyLink
                data-cy="configBackButton"
                component="button"
                type="button"
                level="body-sm"
                color="neutral"
                startDecorator={<ArrowBackIcon fontSize="small" />}
                onClick={onBackClick}
                sx={{ marginBottom: 0.5 }}
              >
                {backLabel}
              </JoyLink>
            )}
            <Link to={linkTo || ''} style={{ textDecoration: 'none' }}>
              <Typography level="h4" marginBottom={2}>
                {title}
              </Typography>
            </Link>
          </Stack>
          {titleRightSlot}
        </Stack>
      )}
      {listHeight !== undefined && (
        <Tree
          ref={treeRef}
          data={data || []}
          // Without it react-arborist clears the selection when it mounts,
          // which can land after the effect above has selected the node.
          selection={selectedId ?? undefined}
          openByDefault={openByDefault}
          disableDrag={
            !onMove
              ? true
              : (node: T) => (node as { readOnly?: boolean })?.readOnly === true
          }
          disableDrop={
            !onMove
              ? true
              : ({ parentNode }) =>
                  (parentNode?.data as { readOnly?: boolean })?.readOnly ===
                  true
          }
          idAccessor={idAccessor}
          childrenAccessor={childrenAccessor}
          indent={16}
          width={width}
          height={listHeight}
          rowHeight={28}
          onMove={handleMove}
        >
          {renderNode}
        </Tree>
      )}
    </Stack>
  );
}
