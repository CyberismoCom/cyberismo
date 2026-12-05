// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Box, Chip, Typography } from '@mui/joy';
import type { NodeRendererProps, NodeApi } from 'react-arborist';
import FiberManualRecord from '@mui/icons-material/FiberManualRecord';
import ErrorIcon from '@mui/icons-material/Error';
import { getStateColor } from '../../lib/utils';
import type { QueryResult } from '@cyberismo/model';
import { BaseTreeNode } from './BaseTreeNode';
import { TreeNodeMarks, TreeNodeTitle } from '../changeset/tracked/TreeMarks';

interface CardTreeNodeProps extends NodeRendererProps<QueryResult<'tree'>> {
  onNodeClick?: (node: NodeApi<QueryResult<'tree'>>) => void;
}

const chipColor = (value: string) => {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return 'neutral';
  if (parsed === 0) return 'neutral.300';
  else if (parsed === 100) return 'success.400';
  else return 'warning.300';
};

export const CardTreeNode = (props: CardTreeNodeProps) => {
  const { node } = props;
  const progress = node.data.progress;
  const statusIndicator = node.data.statusIndicator;

  const statusBox =
    statusIndicator === 'error' ? (
      <Box
        display="flex"
        alignItems="center"
        alignSelf="center"
        width={10}
        height={10}
        marginRight={1}
      >
        <ErrorIcon color="error" sx={{ fontSize: 15 }} />
      </Box>
    ) : (
      <Box
        color={getStateColor(statusIndicator)}
        display="flex"
        alignItems="center"
        alignSelf="center"
        width={10}
        height={10}
        marginRight={1}
      >
        <FiberManualRecord sx={{ fontSize: 15 }} />
      </Box>
    );

  return (
    <BaseTreeNode {...props}>
      {statusBox}
      <Typography
        level="title-sm"
        noWrap
        alignSelf="center"
        sx={{ cursor: 'pointer' }}
      >
        <TreeNodeTitle cardKey={node.data.key}>
          {node.data.title ?? node.data.key}
        </TreeNodeTitle>
      </Typography>
      <TreeNodeMarks cardKey={node.data.key} />
      <Box margin="auto"></Box>
      {progress !== undefined && (
        <Chip
          size="sm"
          sx={{
            backgroundColor: chipColor(progress),
            color: 'common.black',
            fontWeight: 600,
            fontSize: '0.8rem',
            paddingX: 1,
            height: '20px',
            marginLeft: 0.5,
            textAlign: 'center',
            alignSelf: 'center',
          }}
        >
          {progress + '%'}
        </Chip>
      )}
    </BaseTreeNode>
  );
};
