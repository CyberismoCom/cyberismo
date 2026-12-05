// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Button, Breadcrumbs, Link, Typography } from '@mui/joy';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useWriteLabel } from '@/lib/hooks/changeset';
import type { AnyNode } from '../../lib/api/types';
import BaseToolbar from './BaseToolbar';
import { ConfigContextMenu } from '../context-menus';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useScope } from '@/lib/hooks/changeset';

interface ConfigToolbarProps {
  node: AnyNode;
  onUpdate?: () => void;
  onCancel?: () => void;
  enabled?: {
    delete?: boolean;
  };
  disabled?: boolean;
  loading?: boolean;
}

export function ConfigToolbar({
  node,
  onUpdate,
  onCancel,
  loading = false,
  disabled = false,
  enabled,
}: ConfigToolbarProps) {
  const { t } = useTranslation();
  const writeLabel = useWriteLabel();
  const isAdmin = useHasMinRole(UserRole.Admin);
  const { basePath } = useScope();

  // Create breadcrumbs from the node path
  const breadcrumbs = (() => {
    const pathParts = node.name.split('/');

    return (
      <Breadcrumbs size="sm" sx={{ px: 0 }}>
        <Link
          component={RouterLink}
          to={`${basePath}/configuration`}
          color="neutral"
        >
          {t('configuration')}
        </Link>
        {pathParts.map((part, index) => {
          const isLast = index === pathParts.length - 1;
          if (isLast) {
            return (
              <Typography key={index} textColor="text.primary" fontSize="sm">
                {part}
              </Typography>
            );
          } else {
            // For intermediate breadcrumbs, we could make them clickable if needed
            return (
              <Typography key={index} color="neutral" fontSize="sm">
                {part}
              </Typography>
            );
          }
        })}
      </Breadcrumbs>
    );
  })();

  const actions = (
    <>
      {onCancel && (
        <Button
          id="cancelButton"
          variant="plain"
          aria-label="cancel"
          size="sm"
          color="neutral"
          style={{ marginLeft: 8, minWidth: 80 }}
          onClick={onCancel}
          disabled={disabled || loading}
        >
          {t('cancel')}
        </Button>
      )}
      {onUpdate && !node.readOnly && isAdmin && (
        <Button
          variant="solid"
          size="sm"
          aria-label="update"
          data-cy="updateButton"
          style={{ marginLeft: 8, minWidth: 80 }}
          onClick={onUpdate}
          loading={loading}
          disabled={disabled}
        >
          {writeLabel('update')}
        </Button>
      )}
    </>
  );

  return (
    <BaseToolbar
      breadcrumbs={breadcrumbs}
      contextMenu={
        <ConfigContextMenu
          node={node}
          enabled={{
            ...enabled,
            delete: enabled?.delete && !node.readOnly && isAdmin,
          }}
        />
      }
      actions={actions}
    />
  );
}

export default ConfigToolbar;
