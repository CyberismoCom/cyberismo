// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormHelperText,
  FormLabel,
  Input,
  Modal,
  ModalDialog,
  Stack,
  Typography,
} from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import { useAppDispatch } from '@/lib/hooks/redux';
import { addNotification } from '@/lib/slices/notifications';
import { useAvailableProjects } from '@/lib/api/projects';
import { pathForScope, startChangeSet } from '@/lib/api/changesets';
import { scopeFromPath } from '@/lib/changesetScope';

export interface StartChangesetModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Starts a changeset from the project as it is now, with one title. The
 * user then works in it, and so do their agents: the app goes to the same
 * page in the changeset.
 */
export function StartChangesetModal({
  open,
  onClose,
}: StartChangesetModalProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data } = useAvailableProjects();
  const [title, setTitle] = useState('');
  const [starting, setStarting] = useState(false);

  const projectPrefix = scopeFromPath(pathname)?.projectPrefix;
  const projectName =
    data?.projects.find((project) => project.prefix === projectPrefix)?.name ??
    projectPrefix ??
    '';

  const close = () => {
    if (starting) return;
    setTitle('');
    onClose();
  };

  const start = async () => {
    if (!projectPrefix || !title.trim() || starting) return;
    setStarting(true);
    try {
      const changeSet = await startChangeSet(title.trim(), true, projectPrefix);
      // A changeset starts with what the project has: a card that the user
      // made in another changeset is not there.
      const path = await pathForScope(pathname, {
        projectPrefix,
        changeSetId: changeSet.id,
      });
      setTitle('');
      onClose();
      navigate(path);
    } catch (error) {
      dispatch(
        addNotification({
          message: t('changeset.start.failed', {
            error: error instanceof Error ? error.message : String(error),
          }),
          type: 'error',
        }),
      );
    } finally {
      setStarting(false);
    }
  };

  return (
    <Modal open={open} onClose={close}>
      <ModalDialog
        aria-labelledby="start-changeset-title"
        sx={{ width: 560, maxWidth: '100%' }}
      >
        <DialogTitle id="start-changeset-title">
          {t('changeset.start.title')}
        </DialogTitle>
        <Divider />
        <DialogContent>
          <form
            id="start-changeset-form"
            onSubmit={(event) => {
              event.preventDefault();
              void start();
            }}
          >
            <Stack spacing={2}>
              <Typography level="body-md" textColor="text.secondary">
                {t('changeset.start.intro')}
              </Typography>
              <FormControl>
                <FormLabel>{t('changeset.start.titleLabel')}</FormLabel>
                <Input
                  autoFocus
                  data-cy="changesetTitleInput"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  disabled={starting}
                />
                <FormHelperText>
                  {t('changeset.start.titleHelp')}
                </FormHelperText>
              </FormControl>
              <Typography level="body-sm" textColor="text.tertiary">
                {t('changeset.start.from', { project: projectName })}
              </Typography>
            </Stack>
          </form>
        </DialogContent>
        <DialogActions>
          <Button
            type="submit"
            form="start-changeset-form"
            data-cy="confirmStartChangesetButton"
            disabled={!title.trim()}
            loading={starting}
          >
            {t('changeset.start.confirm')}
          </Button>
          <Button
            variant="plain"
            color="neutral"
            onClick={close}
            disabled={starting}
          >
            {t('cancel')}
          </Button>
        </DialogActions>
      </ModalDialog>
    </Modal>
  );
}

export default StartChangesetModal;
