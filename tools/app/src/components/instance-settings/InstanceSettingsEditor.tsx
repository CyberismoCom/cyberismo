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
  InstanceSettings,
  InstanceSettingsChange,
  Notice,
} from '@cyberismo/model';
import SectionHeading from '@/components/config-editors/SectionHeading';
import { FORM_FIELD_MAX_WIDTH } from '@/lib/constants';
import { addNotification } from '@/lib/slices/notifications';
import { isEdited } from '@/lib/slices/pageState';
import {
  draftOf,
  projectSettingsOf,
  settingsChange,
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
 * @param onSave Saves a change; `settings` then gives the settings after
 *   it.
 */
export default function InstanceSettingsEditor({
  settings,
  projects,
  hostNotices,
  onSave,
}: {
  settings: InstanceSettings;
  projects: { prefix: string; name?: string }[];
  hostNotices: Notice[];
  onSave: (change: InstanceSettingsChange) => Promise<unknown>;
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
  const change = settingsChange(settings, instance, projectDrafts);
  const dirty = Object.keys(change).length > 0;

  // Leaving the page with unsaved changes asks first, as other editors do.
  useEffect(() => {
    dispatch(isEdited(dirty));
  }, [dirty, dispatch]);
  useEffect(() => () => void dispatch(isEdited(false)), [dispatch]);

  const reset = () => {
    setInstance(undefined);
    setProjectDrafts({});
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave(change);
      reset();
      dispatch(
        addNotification({
          message: t('instanceSettings.saved'),
          type: 'success',
        }),
      );
    } catch (error) {
      dispatch(
        addNotification({
          message: error instanceof Error ? error.message : t('unknownError'),
          type: 'error',
        }),
      );
    } finally {
      setSaving(false);
    }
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
