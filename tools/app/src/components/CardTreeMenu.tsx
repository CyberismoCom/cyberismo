// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { useAppRouter } from '@/lib/hooks';
import { getConfig } from '@/lib/utils';
import { MoreHoriz } from '@mui/icons-material';
import { Dropdown, ListDivider, MenuButton, Menu, MenuItem } from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { ExportProjectModal } from './modals/ExportCardModal';
import { StartChangesetModal } from './modals/StartChangesetModal';
import { useChangeSetsAvailable } from '@/lib/api/changesets';
import { UserRole, useHasMinRole } from '@/lib/auth';

export const CardTreeMenu = () => {
  const { t } = useTranslation();
  const router = useAppRouter();
  const [isOpen, setIsOpen] = React.useState(false);
  const [startOpen, setStartOpen] = React.useState(false);
  const available = useChangeSetsAvailable();
  const canEdit = useHasMinRole(UserRole.Editor);
  const canStart = available && canEdit;
  return (
    <>
      <Dropdown>
        <MenuButton
          data-cy="projectMenuButton"
          variant="plain"
          size="sm"
          endDecorator={<MoreHoriz />}
        />
        <Menu
          placement="bottom-end"
          sx={{
            boxShadow: 'sm',
            zIndex: 'calc(var(--joy-zIndex-modal) + 1)',
          }}
        >
          {canStart && (
            <>
              <MenuItem
                data-cy="startChangesetMenuItem"
                onClick={() => setStartOpen(true)}
              >
                {t('changeset.menu.start')}
              </MenuItem>
              <ListDivider />
            </>
          )}
          {!getConfig().staticMode && (
            <MenuItem onClick={() => setIsOpen(true)}>
              {t('exportProject')}
            </MenuItem>
          )}
          <MenuItem onClick={() => router.push('/configuration')}>
            {t('configuration')}
          </MenuItem>
        </Menu>
      </Dropdown>
      <ExportProjectModal open={isOpen} onClose={() => setIsOpen(false)} />
      <StartChangesetModal
        open={startOpen}
        onClose={() => setStartOpen(false)}
      />
    </>
  );
};
