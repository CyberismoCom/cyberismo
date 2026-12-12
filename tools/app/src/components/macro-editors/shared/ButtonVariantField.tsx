// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  FormControl,
  FormHelperText,
  FormLabel,
  Option,
  Select,
} from '@mui/joy';
import { useTranslation } from 'react-i18next';
import {
  BUTTON_VARIANTS,
  DEFAULT_BUTTON_VARIANT,
  type ButtonVariant,
} from '@cyberismo/model';

const VARIANT_LABELS: Record<ButtonVariant, string> = {
  solid: 'asciiDocEditor.macros.buttonVariant.solid',
  outlined: 'asciiDocEditor.macros.buttonVariant.outlined',
  soft: 'asciiDocEditor.macros.buttonVariant.soft',
  plain: 'asciiDocEditor.macros.buttonVariant.plain',
};

/** The option `variant` of a macro, left out for the default look */
export function variantOption(variant: ButtonVariant) {
  return variant === DEFAULT_BUTTON_VARIANT ? {} : { variant };
}

/** The look of the button of a macro, in a macro editor */
export function ButtonVariantField({
  value,
  onChange,
}: {
  value: ButtonVariant;
  onChange: (value: ButtonVariant) => void;
}) {
  const { t } = useTranslation();
  return (
    <FormControl>
      <FormLabel>{t('asciiDocEditor.macros.buttonVariant.label')}</FormLabel>
      <Select value={value} onChange={(_, next) => next && onChange(next)}>
        {BUTTON_VARIANTS.map((variant) => (
          <Option key={variant} value={variant}>
            {t(VARIANT_LABELS[variant])}
          </Option>
        ))}
      </Select>
      <FormHelperText>
        {t('asciiDocEditor.macros.buttonVariant.help')}
      </FormHelperText>
    </FormControl>
  );
}
