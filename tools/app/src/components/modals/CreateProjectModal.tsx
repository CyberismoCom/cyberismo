// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState } from 'react';
import {
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  LinearProgress,
  Modal,
  ModalClose,
  ModalDialog,
} from '@mui/joy';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { addNotification } from '@/lib/slices/notifications';
import { useAppDispatch } from '@/lib/hooks';
import { projectEntryPath } from '@/lib/slices/project';
import { useAvailableProjects, useProjectMutations } from '@/lib/api/projects';
import { useProjectModulesImportable } from '@/lib/api/projectSettings';
import { addModule } from '@/lib/api/projectSettings';
import { MethodStep } from './CreateProject/MethodStep';
import { CloneStep } from './CreateProject/CloneStep';
import { ProjectInfoStep } from './CreateProject/ProjectInfoStep';
import {
  canSubmitProjectForm,
  type ProjectFormData,
} from './CreateProject/projectFormUtils.js';
import { ModulesStep } from './CreateProject/ModulesStep';
import { listAllows } from '@/lib/auth';
import { ApiCallError } from '@/lib/swr';
import type { Warning } from '@cyberismo/model';

type WizardStep = 'method' | 'clone' | 'projectInfo' | 'modules';

interface CreateProjectModalProps {
  open: boolean;
  onClose: () => void;
}

// The body of a failed request is not checked against a type, so only the
// warnings that have a message are shown.
function warningsIn(value: unknown): Pick<Warning, 'message'>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((warning: unknown) =>
    typeof warning === 'object' &&
    warning !== null &&
    'message' in warning &&
    typeof warning.message === 'string'
      ? [{ message: warning.message }]
      : [],
  );
}

export function CreateProjectModal({ open, onClose }: CreateProjectModalProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const dispatch = useAppDispatch();

  const [step, setStep] = useState<WizardStep>('method');
  const [isLoading, setIsLoading] = useState(false);
  const [cloneUrl, setCloneUrl] = useState('');
  const [form, setForm] = useState<ProjectFormData>({
    name: '',
    prefix: '',
    category: '',
    description: '',
  });
  const [createdPrefix, setCreatedPrefix] = useState<string | null>(null);
  const [selectedModules, setSelectedModules] = useState<Set<string>>(
    new Set(),
  );
  const { createProject, cloneProject, isUpdating } = useProjectMutations();
  const { mutate: refreshProjects } = useAvailableProjects();

  // The modules step opens only for a user who may change the new project's
  // configuration, so its prefix is set only then.
  const { data: hubModules } = useProjectModulesImportable(
    createdPrefix ?? undefined,
  );

  const notifyWarnings = (warnings: Pick<Warning, 'message'>[]) => {
    for (const warning of warnings) {
      dispatch(addNotification({ message: warning.message, type: 'warning' }));
    }
  };

  const resetState = () => {
    setStep('method');
    setIsLoading(false);
    setCloneUrl('');
    setForm({ name: '', prefix: '', category: '', description: '' });
    setCreatedPrefix(null);
    setSelectedModules(new Set());
  };

  const handleClose = () => {
    if (isLoading) return;
    resetState();
    onClose();
  };

  const handleNavigateToProject = (prefix: string) => {
    // Always the card list: this project was just created or cloned, so any
    // remembered path under its prefix belongs to an older, unrelated project.
    navigate(projectEntryPath(prefix, undefined));
    handleClose();
  };

  const handleClone = async () => {
    if (!cloneUrl.trim()) return;
    setIsLoading(true);
    try {
      const result = await cloneProject({ url: cloneUrl.trim() });
      dispatch(
        addNotification({
          message: t('projectDialog.cloneSuccess'),
          type: 'success',
        }),
      );
      notifyWarnings(result.warnings);
      if (result.projects.length > 0) {
        handleNavigateToProject(result.projects[0].prefix);
      } else {
        handleClose();
      }
    } catch (error) {
      dispatch(
        addNotification({
          message:
            error instanceof Error
              ? error.message
              : t('projectDialog.cloneError'),
          type: 'error',
        }),
      );
      if (error instanceof ApiCallError) {
        notifyWarnings(warningsIn(error.details?.warnings));
      }
      setIsLoading(false);
    }
  };

  const handleCreateProject = async () => {
    if (!canSubmitProjectForm(form)) return;
    setIsLoading(true);
    try {
      const result = await createProject({
        name: form.name.trim(),
        prefix: form.prefix.trim().toLowerCase(),
        category: form.category.trim() || undefined,
        description: form.description.trim() || undefined,
      });
      dispatch(
        addNotification({
          message: t('projectDialog.createSuccess'),
          type: 'success',
        }),
      );
      notifyWarnings(result.warnings);
      // Installing modules changes the new project's configuration.
      const projects = await refreshProjects();
      if (listAllows(projects, result.prefix, 'configuration.write')) {
        setCreatedPrefix(result.prefix);
        setStep('modules');
      } else {
        handleNavigateToProject(result.prefix);
      }
    } catch (error) {
      dispatch(
        addNotification({
          message:
            error instanceof Error
              ? error.message
              : t('projectDialog.createError'),
          type: 'error',
        }),
      );
    }
    setIsLoading(false);
  };

  const handleToggleModule = (moduleName: string) => {
    setSelectedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleName)) next.delete(moduleName);
      else next.add(moduleName);
      return next;
    });
  };

  const handleFinishWithModules = async () => {
    if (!createdPrefix) return;
    setIsLoading(true);
    try {
      for (const moduleName of selectedModules) {
        const mod = hubModules?.find((m) => m.name === moduleName);
        if (mod) {
          await addModule(mod.location, createdPrefix);
        }
      }
    } catch (error) {
      dispatch(
        addNotification({
          message: error instanceof Error ? error.message : t('failedToLoad'),
          type: 'error',
        }),
      );
    }
    setIsLoading(false);
    handleNavigateToProject(createdPrefix);
  };

  const progressValue =
    step === 'method'
      ? 0
      : step === 'clone'
        ? 50
        : step === 'projectInfo'
          ? 50
          : 100;

  const backButtonProps = {
    variant: 'plain' as const,
    color: 'neutral' as const,
    disabled: isLoading,
  };

  return (
    <Modal open={open} onClose={isLoading ? undefined : handleClose}>
      <ModalDialog
        sx={{
          width: { xs: '95vw', sm: '60%' },
          minWidth: { sm: 480 },
          maxHeight: { xs: '95vh', sm: '90%' },
        }}
      >
        <ModalClose disabled={isLoading} />
        <DialogTitle>{t('projectDialog.createTitle')}</DialogTitle>
        <LinearProgress determinate value={progressValue} sx={{ my: 1 }} />
        <Divider />
        <DialogContent sx={{ overflow: 'auto' }}>
          {step === 'method' && (
            <MethodStep
              onSelect={(m) => setStep(m === 'clone' ? 'clone' : 'projectInfo')}
            />
          )}
          {step === 'clone' && (
            <CloneStep
              url={cloneUrl}
              onUrlChange={setCloneUrl}
              disabled={isLoading}
            />
          )}
          {step === 'projectInfo' && (
            <ProjectInfoStep
              form={form}
              onChange={setForm}
              disabled={isLoading}
            />
          )}
          {step === 'modules' && (
            <ModulesStep
              modules={hubModules}
              selectedModules={selectedModules}
              onToggleModule={handleToggleModule}
              disabled={isLoading}
            />
          )}
        </DialogContent>
        <DialogActions>
          {step === 'clone' && (
            <>
              <Button
                onClick={handleClone}
                disabled={!cloneUrl.trim() || isUpdating('clone-project')}
                loading={isUpdating('clone-project')}
              >
                {t('projectDialog.clone')}
              </Button>
              <Button
                {...backButtonProps}
                onClick={() => {
                  setCloneUrl('');
                  setStep('method');
                }}
              >
                {t('projectDialog.back')}
              </Button>
            </>
          )}
          {step === 'projectInfo' && (
            <>
              {/* isLoading, not the mutation's state: it also covers the
                  list refresh after the create, during which a second click
                  would create the project again. */}
              <Button
                onClick={handleCreateProject}
                disabled={!canSubmitProjectForm(form) || isLoading}
                loading={isLoading}
              >
                {t('projectDialog.next')}
              </Button>
              <Button {...backButtonProps} onClick={() => setStep('method')}>
                {t('projectDialog.back')}
              </Button>
            </>
          )}
          {step === 'modules' && (
            <>
              <Button
                onClick={handleFinishWithModules}
                disabled={selectedModules.size === 0 || isLoading}
                loading={isLoading}
              >
                {t('projectDialog.createProject')}
              </Button>
              <Button
                variant="outlined"
                color="neutral"
                onClick={() => {
                  if (createdPrefix) handleNavigateToProject(createdPrefix);
                }}
                disabled={isLoading}
              >
                {t('projectDialog.skip')}
              </Button>
              <Button
                {...backButtonProps}
                onClick={() => setStep('projectInfo')}
              >
                {t('projectDialog.back')}
              </Button>
            </>
          )}
        </DialogActions>
      </ModalDialog>
    </Modal>
  );
}
