// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDispatch } from 'react-redux';
import {
  Box,
  Button,
  FormControl,
  FormHelperText,
  FormLabel,
  Stack,
  Switch,
  Textarea,
  Typography,
} from '@mui/joy';
import type {
  InstanceProjectSettingsChange,
  InstanceSettings,
  InstanceSettingsChange,
  Notice,
} from '@cyberismo/model';
import SectionHeading from '@/components/config-editors/SectionHeading';
import { FORM_FIELD_MAX_WIDTH } from '@/lib/constants';
import { addNotification } from '@/lib/slices/notifications';
import { isEdited } from '@/lib/slices/pageState';
import {
  changesAnything,
  draftOf,
  instanceChange,
  projectChange,
  projectSettingsOf,
  shownDraft,
  withEdits,
  type SettingsDraft as Draft,
  type SettingsEdits,
} from '@/lib/instanceSettings';

function HostNotes({ notices }: { notices: Notice[] }) {
  const { t } = useTranslation();
  return notices.map((notice, index) => (
    <Typography
      key={index}
      level="body-sm"
      textColor="text.secondary"
      data-cy="hostNotice"
    >
      {t('instanceSettings.hostNotice', { text: notice.text })}
    </Typography>
  ));
}

function SettingsFields({
  id,
  draft,
  onChange,
  readOnlyHelp,
  announcementHelp,
  disabled,
}: {
  id: string;
  draft: Draft;
  onChange: (draft: Draft) => void;
  readOnlyHelp: string;
  announcementHelp: string;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Stack spacing={3}>
      <FormControl orientation="horizontal" sx={{ gap: 2 }}>
        <Box sx={{ flex: 1 }}>
          <FormLabel htmlFor={`${id}-readOnly`}>
            {t('instanceSettings.readOnly')}
          </FormLabel>
          <FormHelperText>{readOnlyHelp}</FormHelperText>
        </Box>
        <Switch
          slotProps={{ input: { id: `${id}-readOnly` } }}
          checked={draft.readOnly}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...draft, readOnly: event.target.checked })
          }
        />
      </FormControl>
      <FormControl>
        <FormLabel htmlFor={`${id}-announcement`}>
          {t('instanceSettings.announcement')}
        </FormLabel>
        <Textarea
          slotProps={{ textarea: { id: `${id}-announcement` } }}
          minRows={2}
          value={draft.announcement}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...draft, announcement: event.target.value })
          }
        />
        <FormHelperText>{announcementHelp}</FormHelperText>
      </FormControl>
    </Stack>
  );
}

/**
 * Edits the instance settings: whether the instance, and each project, is
 * read-only, and their announcements. The host's notices for the whole
 * instance are shown with the instance's, and cannot be changed here.
 * @param projects The prefixes of the projects to show.
 * @param onSaveInstance Saves a change to the instance's own settings;
 *   `settings` then gives the settings after it.
 * @param onSaveProject Saves a change to a project's settings, likewise.
 */
export default function InstanceSettingsEditor({
  settings,
  projects,
  hostNotices,
  onSaveInstance,
  onSaveProject,
}: {
  settings: InstanceSettings;
  projects: { prefix: string; name?: string }[];
  hostNotices: Notice[];
  onSaveInstance: (change: InstanceSettingsChange) => Promise<unknown>;
  onSaveProject: (
    prefix: string,
    change: InstanceProjectSettingsChange,
  ) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  // Only what was edited is kept; the rest follows the settings as they
  // load again.
  const [instance, setInstance] = useState<SettingsEdits>();
  const [projectDrafts, setProjectDrafts] = useState<
    Record<string, SettingsEdits>
  >({});
  const [saving, setSaving] = useState(false);

  const instanceShown = shownDraft(draftOf(settings), instance);
  const draftOfProject = (prefix: string) =>
    shownDraft(
      draftOf(projectSettingsOf(settings, prefix)),
      projectDrafts[prefix],
    );
  // What each scope's edits change; only those that change anything.
  const instanceChanged = instanceChange(settings, instance);
  const projectsChanged = Object.keys(projectDrafts)
    .map((prefix) => ({
      prefix,
      change: projectChange(settings, prefix, projectDrafts[prefix]),
    }))
    .filter(({ change }) => changesAnything(change));
  const dirty = changesAnything(instanceChanged) || projectsChanged.length > 0;

  // Leaving the page with unsaved changes asks first, as other editors do.
  useEffect(() => {
    dispatch(isEdited(dirty));
  }, [dirty, dispatch]);
  useEffect(() => () => void dispatch(isEdited(false)), [dispatch]);

  const reset = () => {
    setInstance(undefined);
    setProjectDrafts({});
  };

  // Each scope is saved on its own; one saved is no longer edited, and one
  // that fails stays edited, so nothing is lost.
  const save = async () => {
    setSaving(true);
    const failures: string[] = [];
    const failed = (error: unknown) =>
      failures.push(error instanceof Error ? error.message : t('unknownError'));
    if (changesAnything(instanceChanged)) {
      try {
        await onSaveInstance(instanceChanged);
        setInstance(undefined);
      } catch (error) {
        failed(error);
      }
    }
    for (const { prefix, change } of projectsChanged) {
      try {
        await onSaveProject(prefix, change);
        setProjectDrafts((drafts) => {
          const rest = { ...drafts };
          delete rest[prefix];
          return rest;
        });
      } catch (error) {
        failed(error);
      }
    }
    setSaving(false);
    dispatch(
      addNotification(
        failures.length === 0
          ? { message: t('instanceSettings.saved'), type: 'success' }
          : { message: failures.join('\n'), type: 'error' },
      ),
    );
  };

  return (
    <Stack spacing={3} sx={{ maxWidth: FORM_FIELD_MAX_WIDTH }}>
      <Box>
        <SectionHeading title={t('instanceSettings.instance')} />
        <SettingsFields
          id="instance"
          draft={instanceShown}
          onChange={(draft) =>
            setInstance((edits) => withEdits(edits, instanceShown, draft))
          }
          readOnlyHelp={t('instanceSettings.readOnlyInstanceHelp')}
          announcementHelp={t('instanceSettings.announcementInstanceHelp')}
          disabled={saving}
        />
        <HostNotes notices={hostNotices} />
      </Box>
      {projects.length > 0 && (
        <Box>
          <SectionHeading title={t('instanceSettings.projects')} />
          <Stack spacing={3}>
            {projects.map(({ prefix, name }) => (
              <Box key={prefix} data-cy={`instanceSettings-${prefix}`}>
                <Typography level="title-md" sx={{ mb: 1.5 }}>
                  {name ? `${name} (${prefix})` : prefix}
                </Typography>
                <SettingsFields
                  id={`project-${prefix}`}
                  draft={draftOfProject(prefix)}
                  onChange={(draft) =>
                    setProjectDrafts((drafts) => ({
                      ...drafts,
                      [prefix]: withEdits(
                        drafts[prefix],
                        draftOfProject(prefix),
                        draft,
                      ),
                    }))
                  }
                  readOnlyHelp={t('instanceSettings.readOnlyProjectHelp')}
                  announcementHelp={t(
                    'instanceSettings.announcementProjectHelp',
                  )}
                  disabled={saving}
                />
              </Box>
            ))}
          </Stack>
        </Box>
      )}
      <Stack direction="row" spacing={1}>
        <Button disabled={!dirty} loading={saving} onClick={() => void save()}>
          {t('save')}
        </Button>
        <Button
          variant="plain"
          color="neutral"
          disabled={!dirty || saving}
          onClick={reset}
        >
          {t('cancel')}
        </Button>
      </Stack>
    </Stack>
  );
}
