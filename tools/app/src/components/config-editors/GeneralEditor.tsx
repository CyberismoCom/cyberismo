// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { Stack, Typography, Textarea, IconButton, Tooltip } from '@mui/joy';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import type { GenericNode } from '@/lib/api/types';
import {
  useProjectSettings,
  useProjectSettingsMutations,
  usePublicKey,
} from '@/lib/api';
import { useEditableField } from '@/lib/hooks';
import BaseEditor from './BaseEditor';
import FieldRow from './fields/FieldRow';
import HubsSection from './HubsSection';
import ModulesSection from './ModulesSection';
import TextInput from './fields/TextInput';
import TextareaInput from './fields/TextareaInput';
import { useCan } from '@/lib/auth';
import { FORM_FIELD_MAX_WIDTH } from '@/lib/constants';

type GeneralEditorProps = {
  node: GenericNode<'general'>;
};

type DraftField = 'name' | 'category' | 'description' | 'gitRemoteUrl';
type CarriedDrafts = Partial<Record<DraftField, string>>;

export function GeneralEditor({ node }: GeneralEditorProps) {
  const { t } = useTranslation();
  const { general, isLoading } = useProjectSettings(undefined);
  const { publicKey } = usePublicKey();
  const { isUpdating, updateProject, renamePrefix } =
    useProjectSettingsMutations();
  const canConfigure = useCan('configuration.write');
  const navigate = useNavigate();
  const location = useLocation();

  // A prefix rename remounts this editor, so it carries unsaved edits over.
  const [carried] = useState<CarriedDrafts>(
    () => (location.state as { drafts?: CarriedDrafts } | null)?.drafts ?? {},
  );
  useEffect(() => {
    // Without this, a reload would bring the carried edits back.
    if (location.state) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location, navigate]);

  const isDisabled = Boolean(node.readOnly) || !canConfigure;

  const nameField = useEditableField({
    initialValue: general?.name ?? node.data.name ?? '',
    actionKey: 'update-name',
    readOnly: isDisabled,
    isLoading,
    isUpdating,
    saveValue: (value) => updateProject({ name: value }, 'update-name'),
    initialDraft: carried.name,
  });

  const cardKeyPrefixField = useEditableField({
    initialValue: general?.cardKeyPrefix ?? node.data.cardKeyPrefix ?? '',
    actionKey: 'update-cardKeyPrefix',
    readOnly: isDisabled,
    isLoading,
    isUpdating,
    // The project is served under its new prefix only.
    saveValue: async (value) => {
      const renamed = await renamePrefix(value);
      const fields: [DraftField, typeof nameField][] = [
        ['name', nameField],
        ['category', categoryField],
        ['description', descriptionField],
        ['gitRemoteUrl', gitRemoteUrlField],
      ];
      const drafts: CarriedDrafts = {};
      for (const [key, field] of fields) {
        if (field.dirty) drafts[key] = field.value;
      }
      // The old prefix no longer exists, so stay on this page under the new one.
      navigate(
        `/workspaces/${encodeURIComponent(renamed)}/configuration/general`,
        { replace: true, state: { drafts } },
      );
    },
  });

  const categoryField = useEditableField({
    initialValue: general?.category ?? '',
    actionKey: 'update-category',
    readOnly: isDisabled,
    isLoading,
    isUpdating,
    saveValue: (value) => updateProject({ category: value }, 'update-category'),
    initialDraft: carried.category,
  });

  const descriptionField = useEditableField({
    initialValue: general?.description ?? '',
    actionKey: 'update-description',
    readOnly: isDisabled,
    isLoading,
    isUpdating,
    saveValue: (value) =>
      updateProject({ description: value }, 'update-description'),
    initialDraft: carried.description,
  });

  const isGitRepo = general != null && general.gitRemoteUrl !== null;

  const gitRemoteUrlField = useEditableField({
    initialValue: general?.gitRemoteUrl ?? '',
    actionKey: 'update-gitRemoteUrl',
    readOnly: isDisabled || !isGitRepo,
    isLoading,
    isUpdating,
    saveValue: (value) =>
      updateProject({ gitRemoteUrl: value }, 'update-gitRemoteUrl'),
    initialDraft: carried.gitRemoteUrl,
  });

  const [copied, setCopied] = useState(false);

  const handleCopyPublicKey = async () => {
    if (publicKey) {
      await navigator.clipboard.writeText(publicKey);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <BaseEditor node={node}>
      <Stack spacing={3} sx={{ maxWidth: FORM_FIELD_MAX_WIDTH }}>
        <FieldRow
          dirty={nameField.dirty}
          onSave={() => nameField.save()}
          onCancel={() => nameField.cancel()}
        >
          <TextInput
            label={t('general.projectName')}
            value={nameField.value}
            onChange={(value) => nameField.setValue(value)}
            disabled={nameField.disabled}
          />
        </FieldRow>
        <FieldRow
          dirty={cardKeyPrefixField.dirty}
          onSave={() => cardKeyPrefixField.save()}
          onCancel={() => cardKeyPrefixField.cancel()}
        >
          <TextInput
            label={t('general.cardKeyPrefix')}
            value={cardKeyPrefixField.value}
            onChange={(value) => cardKeyPrefixField.setValue(value)}
            disabled={cardKeyPrefixField.disabled}
          />
        </FieldRow>
        <FieldRow
          dirty={categoryField.dirty}
          onSave={() => categoryField.save()}
          onCancel={() => categoryField.cancel()}
        >
          <TextInput
            label={t('general.projectCategory')}
            value={categoryField.value}
            onChange={(value) => categoryField.setValue(value)}
            disabled={categoryField.disabled}
          />
        </FieldRow>
        <FieldRow
          dirty={descriptionField.dirty}
          onSave={() => descriptionField.save()}
          onCancel={() => descriptionField.cancel()}
        >
          <TextareaInput
            label={t('general.projectDescription')}
            value={descriptionField.value}
            onChange={(value) => descriptionField.setValue(value)}
            disabled={descriptionField.disabled}
          />
        </FieldRow>

        <FieldRow
          dirty={gitRemoteUrlField.dirty}
          onSave={() => gitRemoteUrlField.save()}
          onCancel={() => gitRemoteUrlField.cancel()}
        >
          <TextInput
            label={t('general.gitRemoteUrl')}
            value={
              isGitRepo ? gitRemoteUrlField.value : t('general.notAGitRepo')
            }
            onChange={(value) => gitRemoteUrlField.setValue(value)}
            disabled={gitRemoteUrlField.disabled}
          />
        </FieldRow>

        {isGitRepo && publicKey && (
          <Stack spacing={0.5}>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Typography level="title-md">
                {t('general.gitPushPublicKey')}
              </Typography>
              <Tooltip
                title={
                  copied
                    ? t('general.copiedToClipboard')
                    : t('general.copyToClipboard')
                }
              >
                <IconButton
                  size="sm"
                  variant="plain"
                  onClick={handleCopyPublicKey}
                >
                  <ContentCopyIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
            <Textarea
              readOnly
              minRows={2}
              maxRows={4}
              value={publicKey}
              sx={{ fontFamily: 'monospace', fontSize: 'sm' }}
            />
          </Stack>
        )}

        <ModulesSection disabled={isDisabled} />

        {/* Hubs are looked up to change the modules, which needs configuration.write. */}
        {canConfigure && <HubsSection disabled={isDisabled} />}
      </Stack>
    </BaseEditor>
  );
}

export default GeneralEditor;
