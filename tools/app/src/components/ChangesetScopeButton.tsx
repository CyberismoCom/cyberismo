// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
  Box,
  Dropdown,
  ListDivider,
  ListItemDecorator,
  Menu,
  MenuButton,
  MenuItem,
  Switch,
  Typography,
} from '@mui/joy';
import AddIcon from '@mui/icons-material/Add';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CallSplitIcon from '@mui/icons-material/CallSplit';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import DifferenceOutlinedIcon from '@mui/icons-material/DifferenceOutlined';
import MergeIcon from '@mui/icons-material/Merge';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FolderOutlinedIcon from '@mui/icons-material/FolderOutlined';
import PlaylistAddCheckIcon from '@mui/icons-material/PlaylistAddCheck';
import SyncIcon from '@mui/icons-material/Sync';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import type { ChangeSetInfo } from '@cyberismo/model';
import {
  activateChangeSet,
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
import {
  useActorName,
  useChangesSummary,
  useScope,
} from '@/lib/hooks/changeset';
import { addNotification } from '@/lib/slices/notifications';
import { updateShown } from '@/lib/slices/changesetUpdate';
import { formatDay } from '@/lib/changeReview';
import { currentStep } from '@/lib/changesetUpdate';
import { cardKeyOfPage, pageOfPath } from '@/lib/changesetScope';
import { runChangeSetUpdate } from '@/lib/api/changesetUpdate';
import {
  useChangeStops,
  useHighlightChanges,
} from '@/lib/hooks/trackedChanges';
import { MergeDiscardModals } from './changeset/ChangeSetActions';
import { useChangeSetMerge } from '@/lib/hooks/changesetMerge';
import { Eyebrow } from './Eyebrow';
import { StartChangesetModal } from './modals/StartChangesetModal';

// The app bar is dark in both themes, and no Joy token gives a light tint
// over it. This is the hover and open tint that the design draws for plain
// buttons on the bar.
const BAR_TINT = 'rgba(255 255 255 / 0.12)';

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
  const { projectPrefix, changeSetId } = useScope();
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
  const summary = useChangesSummary();
  const [startOpen, setStartOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const session = useAppSelector((state) => state.changesetUpdate.session);
  const highlight = useHighlightChanges();
  // The panel counts each change, as "Next change" visits them.
  const { stops } = useChangeStops();
  const [confirming, setConfirming] = useState<'merge' | 'discard'>();
  const cardKey = cardKeyOfPage(pageOfPath(pathname));
  const merge = useChangeSetMerge(
    projectPrefix,
    changeSet?.status === 'active' ? changeSet : undefined,
    changes,
  );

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
    // Agents follow the changeset that the user works in. Leaving a
    // changeset that is not the active one, such as one opened from a
    // link, leaves the active one as it is. The page does not wait for it,
    // as the backend changes it only after an update that runs now ends.
    if (!canEdit) return;
    const follow = target
      ? activateChangeSet(target, projectPrefix)
      : changeSet?.active
        ? deactivateChangeSet(projectPrefix)
        : undefined;
    follow?.catch((error: unknown) =>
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
          sx={(theme) => ({
            ml: { xs: 1.5, sm: 3 },
            // On a narrow bar, the buttons after it never touch it.
            mr: { xs: 1, sm: 0 },
            minWidth: 0,
            maxWidth: { xs: 150, sm: 420 },
            flexShrink: 1,
            whiteSpace: 'nowrap',
            ...(inChangeSet
              ? {
                  // The dark scheme makes primary 600 and 700 light, which
                  // Joy takes for the soft hover and active fills: the
                  // title would not show on them. The tint of the bar over
                  // the soft fill marks the hover instead.
                  [theme.getColorSchemeSelector('dark')]: {
                    '&:hover, &:active, &[aria-expanded="true"]': {
                      bgcolor: 'primary.softBg',
                      backgroundImage: `linear-gradient(${BAR_TINT}, ${BAR_TINT})`,
                    },
                  },
                }
              : {
                  color: 'common.white',
                  '&:hover, &:active, &[aria-expanded="true"]': {
                    bgcolor: BAR_TINT,
                    // Joy darkens the text of a plain neutral button on
                    // hover, which the dark bar would hide.
                    color: 'common.white',
                  },
                }),
          })}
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
            boxShadow: 'sm',
            zIndex: 'calc(var(--joy-zIndex-modal) + 1)',
          })}
        >
          <Box sx={{ px: 2, py: 1 }}>
            {inChangeSet ? (
              <>
                <Eyebrow>{t('changeset.menu.changesetHeading')}</Eyebrow>
                <Typography level="title-sm" fontWeight="lg">
                  {changeSet.title}
                </Typography>
                <Typography level="body-xs" textColor="text.tertiary">
                  {t('changeset.menu.started', {
                    date: formatDay(changeSet.created, i18n.language),
                    name: actorName(changeSet.owner),
                  })}{' '}
                  {changes &&
                    (summary(changes)
                      ? t('changeset.menu.summary', {
                          summary: summary(changes),
                        })
                      : t('changeset.menu.noChanges'))}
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
                <Typography level="title-sm" fontWeight="lg">
                  {projectName}
                </Typography>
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
                data-cy="highlightChangesItem"
                role="menuitemcheckbox"
                aria-checked={highlight.on}
                onClick={() => highlight.setOn(!highlight.on)}
              >
                <ListItemDecorator>
                  <DifferenceOutlinedIcon />
                </ListItemDecorator>
                <Box component="span" sx={{ flex: 1 }}>
                  {t('changeset.tracked.highlight')}
                </Box>
                <Switch
                  size="sm"
                  checked={highlight.on}
                  tabIndex={-1}
                  slotProps={{ input: { 'aria-hidden': true } }}
                  sx={{ pointerEvents: 'none' }}
                />
              </MenuItem>
              <MenuItem
                data-cy="allChangesItem"
                onClick={() => highlight.setPanelOpen(true)}
              >
                <ListItemDecorator>
                  <PlaylistAddCheckIcon />
                </ListItemDecorator>
                <Box component="span" sx={{ flex: 1 }}>
                  {t('changeset.tracked.allChanges')}
                </Box>
                <Typography level="body-xs" textColor="text.tertiary">
                  {stops.length}
                </Typography>
              </MenuItem>
              {canEdit && changes && (
                <>
                  <MenuItem
                    data-cy="updateChangesetItem"
                    disabled={
                      changeSet.updating ||
                      !!changes.unrecordedEdits ||
                      !!session
                    }
                    onClick={() =>
                      void runChangeSetUpdate(
                        dispatch,
                        projectPrefix,
                        changeSet.id,
                      )
                    }
                  >
                    <ListItemDecorator>
                      <SyncIcon />
                    </ListItemDecorator>
                    {t('changeset.update.action')}
                  </MenuItem>
                  <MenuItem
                    data-cy="mergeChangesetItem"
                    disabled={!merge.canMerge}
                    onClick={() => setConfirming('merge')}
                  >
                    <ListItemDecorator>
                      <MergeIcon />
                    </ListItemDecorator>
                    {t('changeset.tracked.mergeItem')}
                  </MenuItem>
                  <MenuItem
                    data-cy="discardChangesetItem"
                    color="danger"
                    disabled={changeSet.updating}
                    onClick={() => setConfirming('discard')}
                  >
                    <ListItemDecorator>
                      <DeleteOutlineIcon />
                    </ListItemDecorator>
                    {t('changeset.tracked.discardItem')}
                  </MenuItem>
                </>
              )}
              <ListDivider />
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
      {inChangeSet && changes && (
        <MergeDiscardModals
          confirming={confirming}
          onClose={() => setConfirming(undefined)}
          projectPrefix={projectPrefix}
          changeSet={changeSet}
          changes={changes}
          warnings={merge.check?.warnings ?? []}
          cardKey={cardKey}
        />
      )}
    </>
  );
}

/**
 * The switch of the app bar that highlights the changes of the changeset
 * the user is in, in the project view. Nothing in the project.
 */
export function HighlightChangesSwitch() {
  const { t } = useTranslation();
  const { available, on, setOn } = useHighlightChanges();
  if (!available) return null;
  return (
    <Switch
      size="md"
      checked={on}
      onChange={(event) => setOn(event.target.checked)}
      data-cy="highlightChangesSwitch"
      slotProps={{ input: { 'aria-label': t('changeset.tracked.highlight') } }}
      endDecorator={
        <Typography level="title-sm" textColor="common.white">
          {t('changeset.tracked.highlight')}
        </Typography>
      }
      sx={{
        ml: 1.5,
        display: { xs: 'none', sm: 'inline-flex' },
        // The bar is dark in both themes: the track off shows on it.
        '--Switch-trackBackground': on ? undefined : 'rgba(255 255 255 / 0.32)',
      }}
    />
  );
}

export default ChangesetScopeButton;
