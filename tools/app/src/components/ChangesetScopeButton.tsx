// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
  Box,
  Button,
  Dropdown,
  ListDivider,
  ListItemDecorator,
  Menu,
  MenuButton,
  MenuItem,
  Typography,
} from '@mui/joy';
import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CallSplitIcon from '@mui/icons-material/CallSplit';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import PlaylistAddCheckIcon from '@mui/icons-material/PlaylistAddCheck';
import SyncIcon from '@mui/icons-material/Sync';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import type { ChangeList, ChangeSetInfo } from '@cyberismo/model';
import {
  activateChangeSet,
  changeCount,
  deactivateChangeSet,
  pathForScope,
  useChangeList,
  useChangeSet,
  useChangeSets,
  useChangeSetsAvailable,
} from '@/lib/api/changesets';
import { useAvailableProjects } from '@/lib/api/projects';
import { useUser } from '@/lib/api/user';
import { UserRole, useHasMinRole } from '@/lib/auth';
import { useAppDispatch, useAppSelector } from '@/lib/hooks/redux';
import { useActorName, useScope } from '@/lib/hooks/changeset';
import { addNotification } from '@/lib/slices/notifications';
import { updateShown } from '@/lib/slices/changesetUpdate';
import { formatDay } from '@/lib/changeReview';
import { currentStep } from '@/lib/changesetUpdate';
import { CountBadge } from './CountBadge';
import { Eyebrow } from './Eyebrow';
import { StartChangesetModal } from './modals/StartChangesetModal';

// The scope button sits on the app bar, which is dark in both themes. Joy
// has no token for a light tint over it; this is the tint of the bar's
// other plain buttons when their menu is open.
const BAR_TINT = 'rgba(255 255 255 / 0.12)';

/** The changes a changeset has, as the menu says them. */
function useChangesSummary() {
  const { t } = useTranslation();
  return (changes: ChangeList | undefined) => {
    if (!changes) return '';
    const { cards, configuration } = changes.counts;
    const cardsText = t('changeset.menu.cards', { count: cards });
    const configurationText = t('changeset.menu.configurationChanges', {
      count: configuration,
    });
    if (cards > 0 && configuration > 0) {
      return t('changeset.menu.summaryBoth', {
        cards: cardsText,
        configuration: configurationText,
      });
    }
    if (cards > 0 || configuration > 0) {
      return t('changeset.menu.summaryOne', {
        changes: cards > 0 ? cardsText : configurationText,
      });
    }
    return t('changeset.menu.noChanges');
  };
}

/**
 * The scope button of the app bar: where edits go now, the project or a
 * changeset, and a menu to start a changeset, switch between the user's
 * open changesets and go back to the project.
 */
export function ChangesetScopeButton() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const { pathname } = useLocation();
  const { projectPrefix, changeSetId, basePath } = useScope();
  const available = useChangeSetsAvailable();
  const { data: changeSets } = useChangeSets();
  const { data: changeSet } = useChangeSet(changeSetId);
  const { data: changes } = useChangeList(
    changeSet?.status === 'active' ? changeSetId : null,
  );
  const { data: projects } = useAvailableProjects();
  const { user } = useUser();
  // Choosing the changeset that agents follow and starting another one do
  // not write to the changeset in the URL: an update of it does not stop
  // them.
  const canEdit = useHasMinRole(UserRole.Editor, { ignoreUpdating: true });
  const actorName = useActorName();
  const changesSummary = useChangesSummary();
  const [startOpen, setStartOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const session = useAppSelector((state) => state.changesetUpdate.session);

  if (!projectPrefix || (!available && !changeSetId)) return null;
  // Until the changeset is known, the button could say the wrong scope.
  if (changeSetId && !changeSet) return null;

  // A closed changeset shows no pages; edits go nowhere but the project.
  const inChangeSet = changeSet?.status === 'active';
  const projectName =
    projects?.projects.find((project) => project.prefix === projectPrefix)
      ?.name ?? projectPrefix;
  const others = (changeSets ?? []).filter(
    (each) =>
      each.status === 'active' &&
      each.id !== changeSetId &&
      (!user || each.owner.id === user.id),
  );

  const go = async (target: string | null) => {
    navigate(
      await pathForScope(pathname, {
        projectPrefix,
        ...(target && { changeSetId: target }),
      }),
    );
    // Agents follow the changeset that the user works in. The page does
    // not wait for it, as the backend changes it only after an update that
    // runs now ends.
    if (!canEdit) return;
    const follow = target
      ? activateChangeSet(target, projectPrefix)
      : deactivateChangeSet(projectPrefix);
    follow.catch((error: unknown) =>
      dispatch(
        addNotification({
          message: t('changeset.switchFailed', {
            error: error instanceof Error ? error.message : String(error),
          }),
          type: 'error',
        }),
      ),
    );
  };

  // While an update runs, the button shows its progress. When the user
  // hid the dialog of that update, the button opens it again.
  const updating = inChangeSet && changeSet.updating;
  const current = currentStep(changeSet?.progress);
  const updateText = !updating
    ? undefined
    : current
      ? t('changeset.update.running.scope', current)
      : t('changeset.update.running.scopeStarting');
  const showsUpdate =
    updating &&
    session?.phase === 'running' &&
    session.hidden &&
    session.projectPrefix === projectPrefix &&
    session.changeSetId === changeSetId;

  const changeSetItem = (each: ChangeSetInfo) => (
    <MenuItem key={each.id} onClick={() => void go(each.id)}>
      <ListItemDecorator>
        <CallSplitIcon />
      </ListItemDecorator>
      <Box component="span" sx={{ flex: 1, minWidth: 0 }}>
        {each.title}
      </Box>
      <Typography level="body-xs" textColor="text.tertiary">
        {each.reviewProgress.cards}
      </Typography>
    </MenuItem>
  );

  return (
    <>
      <Dropdown
        open={menuOpen}
        onOpenChange={(_event, open) => {
          if (open && showsUpdate) dispatch(updateShown());
          else setMenuOpen(open);
        }}
      >
        <MenuButton
          size="sm"
          data-cy="changesetScopeButton"
          // When the dialog of an update is hidden, the button opens it
          // rather than the menu.
          aria-haspopup={showsUpdate ? 'dialog' : 'menu'}
          variant={inChangeSet ? 'soft' : 'plain'}
          color={inChangeSet ? 'primary' : 'neutral'}
          aria-label={
            inChangeSet && updateText
              ? t('changeset.scope.updating', {
                  title: changeSet.title,
                  progress: updateText,
                })
              : inChangeSet
                ? t('changeset.scope.openMenu', { title: changeSet.title })
                : undefined
          }
          startDecorator={
            updating ? (
              <SyncIcon />
            ) : inChangeSet ? (
              <CallSplitIcon />
            ) : (
              <FolderOutlinedIcon />
            )
          }
          endDecorator={
            <ExpandMoreIcon
              sx={{ display: { xs: 'none', sm: 'inline-block' } }}
            />
          }
          sx={{
            ml: { xs: 1.5, sm: 3 },
            minWidth: 0,
            maxWidth: { xs: 150, sm: 420 },
            flexShrink: 1,
            whiteSpace: 'nowrap',
            ...(!inChangeSet && {
              color: 'common.white',
              '&:hover, &:active, &[aria-expanded="true"]': {
                bgcolor: BAR_TINT,
              },
            }),
          }}
        >
          {inChangeSet ? (
            <Box
              component="span"
              sx={{ display: 'flex', gap: 'var(--Button-gap)', minWidth: 0 }}
            >
              <Box
                component="span"
                sx={{
                  fontWeight: 'md',
                  display: { xs: 'none', sm: 'inline' },
                }}
              >
                {t('changeset.scope.changesetLabel')}
              </Box>
              <Box
                component="span"
                sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {updateText ?? changeSet.title}
              </Box>
            </Box>
          ) : (
            t('changeset.scope.project')
          )}
        </MenuButton>
        <Menu
          placement="bottom-start"
          data-cy="changesetScopeMenu"
          sx={(theme) => ({
            width: 340,
            maxWidth: `calc(100vw - ${theme.spacing(4)})`,
            '--ListItem-paddingX': theme.spacing(2),
            '--ListItemDecorator-size': theme.spacing(4),
            zIndex: 'calc(var(--joy-zIndex-modal) + 1)',
          })}
        >
          <Box sx={{ px: 2, py: 1 }}>
            {inChangeSet ? (
              <>
                <Eyebrow>{t('changeset.menu.changesetHeading')}</Eyebrow>
                <Typography level="title-sm">{changeSet.title}</Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {t('changeset.menu.started', {
                    date: formatDay(changeSet.created, i18n.language),
                    name: actorName(changeSet.owner),
                  })}{' '}
                  {changesSummary(changes)}
                </Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {updating
                    ? t('changeset.update.readOnly')
                    : t('changeset.menu.editsGoToChangeset')}
                </Typography>
              </>
            ) : (
              <>
                <Eyebrow>{t('changeset.menu.projectHeading')}</Eyebrow>
                <Typography level="title-sm">{projectName}</Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {t('changeset.menu.editsGoToProject')}
                </Typography>
              </>
            )}
          </Box>
          <ListDivider />
          {inChangeSet && (
            <>
              <MenuItem
                data-cy="reviewChangesItem"
                onClick={() => navigate(`${basePath}/review`)}
              >
                <ListItemDecorator>
                  <PlaylistAddCheckIcon />
                </ListItemDecorator>
                <Box component="span" sx={{ flex: 1 }}>
                  {t('changeset.menu.reviewChanges')}
                </Box>
                <Typography level="body-xs" textColor="text.tertiary">
                  {changeCount(changes)}
                </Typography>
              </MenuItem>
              <MenuItem
                data-cy="backToProjectItem"
                onClick={() => void go(null)}
              >
                <ListItemDecorator>
                  <ArrowBackIcon />
                </ListItemDecorator>
                {t('changeset.menu.backToProject')}
              </MenuItem>
              {others.length > 0 && <ListDivider />}
            </>
          )}
          {!inChangeSet && canEdit && available && (
            <>
              <MenuItem
                data-cy="startChangesetItem"
                onClick={() => setStartOpen(true)}
              >
                <ListItemDecorator>
                  <AddIcon />
                </ListItemDecorator>
                {t('changeset.menu.start')}
              </MenuItem>
              {others.length > 0 && <ListDivider />}
            </>
          )}
          {others.length > 0 && (
            <>
              <Box sx={{ px: 2, pt: 1, pb: 0.5 }}>
                <Eyebrow>
                  {inChangeSet
                    ? t('changeset.menu.switchChangeset')
                    : t('changeset.menu.yourOpenChangesets')}
                </Eyebrow>
              </Box>
              {others.map(changeSetItem)}
            </>
          )}
          {inChangeSet && canEdit && available && (
            <>
              <ListDivider />
              <MenuItem
                data-cy="startChangesetItem"
                onClick={() => setStartOpen(true)}
              >
                <ListItemDecorator>
                  <AddIcon />
                </ListItemDecorator>
                {t('changeset.menu.start')}
              </MenuItem>
            </>
          )}
        </Menu>
      </Dropdown>
      <StartChangesetModal
        open={startOpen}
        onClose={() => setStartOpen(false)}
      />
    </>
  );
}

/**
 * The link of the app bar to the review of the changeset the user is in,
 * with the count of its changes. Nothing in the project.
 */
export function ChangesetReviewLink() {
  const { t } = useTranslation();
  const { changeSetId, basePath } = useScope();
  const { data: changeSet } = useChangeSet(changeSetId);
  const open = changeSet?.status === 'active';
  const { data: changes } = useChangeList(open ? changeSetId : null);
  if (!changeSetId || !open) return null;
  const count = changeCount(changes);
  return (
    <Button
      size="sm"
      variant="plain"
      component={Link}
      to={`${basePath}/review`}
      data-cy="changesetReviewLink"
      aria-label={t('changeset.reviewLabel', { count })}
      endDecorator={<CountBadge count={count} />}
      sx={{
        ml: 0.5,
        display: { xs: 'none', sm: 'inline-flex' },
        color: 'common.white',
        '&:hover, &:active': { bgcolor: BAR_TINT },
      }}
    >
      {t('changeset.review')}
    </Button>
  );
}

export default ChangesetScopeButton;
