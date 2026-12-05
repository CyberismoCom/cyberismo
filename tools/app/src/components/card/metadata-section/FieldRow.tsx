// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useTranslation } from 'react-i18next';
import {
  Accordion,
  AccordionDetails,
  Box,
  IconButton,
  Stack,
  Tooltip,
} from '@mui/joy';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import type { DataType, MetadataValue } from '@/lib/definitions';
import type { EnumDefinition } from '@cyberismo/model/types/queries';
import type { ActorRef } from '@cyberismo/model';
import {
  AuthorMarks,
  TrackedTag,
} from '@/components/changeset/tracked/Tracked';
import {
  changeBarSx,
  currentSx,
} from '@/components/changeset/tracked/trackedCard';
import EditableField, { FieldLabel } from '@/components/EditableField';
import { OverrideEditorFrame, OverriddenMarker } from './OverrideEditorFrame';
import { metadataValueToString } from '@/lib/utils';
import { isOverridden, presentsAsOverride } from './customFieldRow';
import { useFieldEditForm } from './useFieldEditForm';
import {
  fieldRowFrameSx,
  containerRowSx,
  rowValueWidthSx,
} from '@/components/fieldRowFrame';

export interface FieldRowProps {
  id?: string;
  expanded?: boolean;
  value: MetadataValue | null | undefined;
  label: string;
  dataType: DataType | 'label';
  description?: string;
  enumValues?: EnumDefinition[];
  isEditing?: boolean;
  disabled?: boolean;
  /** Tooltip on the disabled row. */
  disabledReason?: string;
  /** Omit the visible label; the display name becomes the control's aria-label. */
  hideLabel?: boolean;
  /** Read-mode text for an empty value; without it an empty value shows nothing. */
  emptyText?: string;
  /** True for a calculated field that can be overridden by the user. */
  overrideMode?: boolean;
  /** The stored override, edited when `overrideMode`. `value` stays the effective value. */
  overrideValue?: MetadataValue;
  /** The computed value shown on the "Calculated value" line while editing, when `overrideMode`. */
  calculatedValue?: MetadataValue;
  onStartEdit?: () => void;
  onSave?: (value: MetadataValue) => void;
  onAutoSave?: (value: MetadataValue) => void;
  onCancel?: () => void;
  /** The change of a changeset to the field, which the row marks. */
  change?: TrackedFieldChange;
}

/** A change of a field as its row marks it: the value before and its authors. */
export interface TrackedFieldChange {
  before: MetadataValue;
  authors: ActorRef[];
  /** The id of the change, which the page scrolls to. */
  stop: string;
  /** Whether the user is at this change now. */
  current: boolean;
  /** A calculated value, which changes with other changes. */
  calculated?: boolean;
}

export function FieldRow({
  id,
  expanded,
  value,
  label,
  dataType,
  description,
  enumValues,
  isEditing,
  disabled,
  disabledReason,
  hideLabel,
  emptyText,
  overrideMode,
  overrideValue,
  calculatedValue,
  onStartEdit,
  onSave,
  onAutoSave,
  onCancel,
  change,
}: FieldRowProps) {
  const { t } = useTranslation();
  const row = {
    value,
    overrideMode,
    overrideValue,
    calculatedValue,
    dataType,
    enumValues,
  };
  const presentAsOverride = presentsAsOverride(row);
  const formatValue = (v: MetadataValue) =>
    metadataValueToString(v ?? null, dataType, t, enumValues);

  const {
    rowRef,
    isDirty,
    clearDisabled,
    editorField,
    handleSave,
    handleBlur,
    handleCancel,
    handleKeyDown,
  } = useFieldEditForm({
    row,
    isEditing,
    disabled,
    ariaLabel: hideLabel ? label : undefined,
    clearable: !presentAsOverride,
    onSave,
    onAutoSave,
    onCancel,
  });

  const isClickable = !disabled && !isEditing && !!onStartEdit;

  const saveCancelButtons = (
    <>
      {onSave && (
        <IconButton
          data-cy="fieldSaveButton"
          size="sm"
          variant="soft"
          color="primary"
          disabled={!isDirty}
          onClick={handleSave}
          onMouseDown={(e) => e.preventDefault()}
        >
          <CheckIcon />
        </IconButton>
      )}
      <IconButton
        data-cy="fieldCancelButton"
        size="sm"
        variant="soft"
        color="neutral"
        onClick={handleCancel}
        onMouseDown={(e) => e.preventDefault()}
      >
        <CloseIcon />
      </IconButton>
    </>
  );

  return (
    <Accordion
      id={id}
      expanded={expanded}
      data-change-stop={change?.calculated ? undefined : change?.stop}
      sx={{
        ...(change && !isEditing && changeBarSx({ xs: 8, sm: 12 })),
        ...currentSx(!!change?.current),
        ...fieldRowFrameSx,
        borderColor: isEditing ? 'primary.300' : fieldRowFrameSx.borderColor,
        marginY: expanded ? fieldRowFrameSx.marginY : 0,
        // The rule ties a label to its value; without a label there is nothing to tie.
        ...(hideLabel && { borderLeft: 0 }),
        ...(isClickable && {
          cursor: 'pointer',
          '&:hover': {
            borderColor: 'primary.200',
            backgroundColor: 'background.level1',
          },
        }),
      }}
    >
      <AccordionDetails>
        {isEditing ? (
          <Stack
            ref={rowRef}
            sx={containerRowSx}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
          >
            <FieldLabel
              label={label}
              description={hideLabel ? undefined : description}
              disabled={disabled}
              edit={true}
              visuallyHidden={hideLabel}
            />
            {presentAsOverride ? (
              <OverrideEditorFrame
                calculatedValue={formatValue(calculatedValue ?? null)}
                editor={editorField}
                clearDisabled={disabled || clearDisabled}
                onClear={() => onSave?.(null)}
                actions={saveCancelButtons}
              />
            ) : (
              <Stack
                direction="row"
                alignItems="flex-start"
                spacing={0.5}
                sx={[
                  { flexGrow: 1, minWidth: 0 },
                  rowValueWidthSx,
                  // In a narrow container the buttons drop below the editor.
                  { flexWrap: 'wrap', rowGap: 0.5 },
                ]}
              >
                <Box flexGrow={1} minWidth={0} sx={{ flexBasis: '8rem' }}>
                  {editorField}
                </Box>
                {saveCancelButtons}
              </Stack>
            )}
          </Stack>
        ) : (
          <Tooltip
            title={disabled ? disabledReason : undefined}
            describeChild
            placement="top-start"
            disableInteractive
          >
            <Box
              onClick={isClickable ? onStartEdit : undefined}
              data-cy="editableFieldRow"
            >
              <EditableField
                value={value ?? null}
                label={label}
                dataType={dataType}
                description={description}
                enumValues={enumValues}
                edit={false}
                disabled={disabled}
                hideLabel={hideLabel}
                emptyText={emptyText}
                trackedBefore={
                  change ? formatValue(change.before) || null : undefined
                }
                valueDecorator={
                  <>
                    {isOverridden(row) && (
                      <OverriddenMarker
                        calculatedValue={formatValue(calculatedValue ?? null)}
                      />
                    )}
                    {change?.calculated && (
                      <TrackedTag>
                        {t('changeset.tracked.calculated')}
                      </TrackedTag>
                    )}
                    {change && change.authors.length > 0 && (
                      <Box component="span" sx={{ ml: 1 }}>
                        <AuthorMarks authors={change.authors} />
                      </Box>
                    )}
                  </>
                }
              />
            </Box>
          </Tooltip>
        )}
      </AccordionDetails>
    </Accordion>
  );
}
