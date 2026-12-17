// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The results page's filter bar: This project, Card type, State, Labels,
// More filters, one chip per field filter, then Clear filters. On a phone, a
// Filters button and a summary instead, and one sheet with every filter.
// Every menu lists what `search/filters` offers for the projects in scope.

import { useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Divider,
  Input,
  List,
  ListDivider,
  ListItem,
  ListItemButton,
  ListSubheader,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/joy';
import FilterListIcon from '@mui/icons-material/FilterList';
import SearchIcon from '@mui/icons-material/Search';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  DataType,
  FieldOption,
  ProjectListing,
  SearchFilterOptions,
  WorkflowCategory,
} from '@cyberismo/model';
import { FilterButton } from '@/components/search/FilterButton';
import {
  FilterSheet,
  type SheetNote,
  type SheetRow,
} from '@/components/search/FilterSheet';
import { StateDot } from '@/components/search/Highlighted';
import {
  COARSE,
  TAP,
  TAP_ROWS,
  TOUCH_INPUT,
  useCoarsePointer,
  useSheets,
} from '@/components/search/touch';
import { categoryOf, categoryValue, type FieldFilter } from './url';
import type { SearchState } from './url';
import { stateMenu } from './state-menu';
import { fieldFilterLabel, fieldFilterValue, summary } from './labels';

/** The data types a field filter has a control for in v1. */
const CONTROLLED: DataType[] = [
  'boolean',
  'integer',
  'number',
  'date',
  'enum',
  'list',
  'person',
];

const categoryName = (t: TFunction, category: WorkflowCategory) =>
  t(`search.category.${category}`);

/** Radios 44px tall on a touch screen. */
const RADIOS = {
  [COARSE]: { '& .MuiRadio-root': { minHeight: 44, alignItems: 'center' } },
};

function CheckList({
  items,
  selected,
  onChange,
  find,
  emptyText,
}: {
  items: {
    value: string;
    label: React.ReactNode;
    text: string;
    group?: string;
  }[];
  selected: string[];
  onChange: (values: string[]) => void;
  /** The placeholder of a find box over the list. */
  find?: string;
  /** Shown when no item is listed. */
  emptyText: string;
}) {
  const [text, setText] = useState('');
  // On a touch screen the keyboard would cover the list.
  const coarse = useCoarsePointer();
  const shown = items.filter((item) =>
    item.text.toLowerCase().includes(text.toLowerCase()),
  );
  const groups = [...new Set(shown.map((item) => item.group ?? ''))];
  return (
    <Stack spacing={1}>
      {find && (
        <Input
          size="sm"
          autoFocus={!coarse}
          placeholder={find}
          sx={TOUCH_INPUT}
          startDecorator={<SearchIcon />}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {shown.length === 0 && (
        <Typography level="body-sm" sx={{ px: 1, color: 'text.tertiary' }}>
          {emptyText}
        </Typography>
      )}
      <List size="sm" sx={TAP_ROWS}>
        {groups.map((group) => (
          <ListItem nested key={group}>
            {group && <ListSubheader>{group}</ListSubheader>}
            <List size="sm" sx={TAP_ROWS}>
              {shown
                .filter((item) => (item.group ?? '') === group)
                .map((item) => (
                  <ListItem key={item.value}>
                    <Checkbox
                      size="sm"
                      label={item.label}
                      checked={selected.includes(item.value)}
                      onChange={(e) =>
                        onChange(
                          e.target.checked
                            ? [...selected, item.value]
                            : selected.filter((s) => s !== item.value),
                        )
                      }
                    />
                  </ListItem>
                ))}
            </List>
          </ListItem>
        ))}
      </List>
    </Stack>
  );
}

const plain = (value: string, label = value) => ({ value, label, text: label });

/** The control of one field filter; null removes the filter. */
function FieldPanel({
  field,
  filter,
  onChange: setFilter,
  removable = true,
}: {
  field: FieldOption;
  filter?: FieldFilter;
  onChange: (filter: FieldFilter | null) => void;
  /** A Remove button under the control; the phone sheet unticks instead. */
  removable?: boolean;
}) {
  const { t } = useTranslation();
  // The panel offers only the filters the field's data type takes.
  const onChange = (filter: object | null) =>
    setFilter(filter as FieldFilter | null);
  const base = {
    on: 'field',
    name: field.value,
    dataType: field.dataType,
  } as const;
  const isEmpty = !!filter && 'isEmpty' in filter;
  const anyOf = filter && 'anyOf' in filter ? filter.anyOf : [];
  const between = filter && 'between' in filter ? filter.between : null;
  // Range ends are sent when the input is left, not on every keystroke.
  const [ends, setEnds] = useState<[string, string]>([
    between?.[0] === null || between === null ? '' : String(between[0]),
    between?.[1] === null || between === null ? '' : String(between[1]),
  ]);
  const setAnyOf = (values: (string | boolean)[]) =>
    onChange(values.length ? { ...base, anyOf: values } : null);
  const noValue = (
    <Checkbox
      size="sm"
      label={t('search.noValue')}
      checked={isEmpty}
      sx={{ [COARSE]: { minHeight: 44, alignItems: 'center' } }}
      onChange={(e) =>
        onChange(e.target.checked ? { ...base, isEmpty: true } : null)
      }
    />
  );

  let body: React.ReactNode;
  if (field.dataType === 'boolean') {
    const current = isEmpty ? 'empty' : anyOf.length ? String(anyOf[0]) : '';
    body = (
      <RadioGroup
        size="sm"
        value={current}
        sx={RADIOS}
        onChange={(e) =>
          onChange(
            e.target.value === 'empty'
              ? { ...base, isEmpty: true }
              : { ...base, anyOf: [e.target.value === 'true'] },
          )
        }
      >
        <Radio value="true" label={t('yes')} />
        <Radio value="false" label={t('no')} />
        <Radio value="empty" label={t('search.noValue')} />
      </RadioGroup>
    );
  } else if (
    field.dataType === 'enum' ||
    field.dataType === 'list' ||
    field.dataType === 'person'
  ) {
    body = (
      <>
        <CheckList
          find={
            field.dataType === 'person' ? t('search.findPerson') : undefined
          }
          items={(field.values ?? []).map((v) => plain(v.value, v.label))}
          selected={anyOf.filter((v) => typeof v === 'string')}
          onChange={setAnyOf}
          emptyText={t('search.noValues')}
        />
        {noValue}
      </>
    );
  } else {
    const date = field.dataType === 'date';
    const commit = (next: [string, string]) => {
      const end = (v: string) => (v === '' ? null : date ? v : Number(v));
      onChange(
        next[0] === '' && next[1] === ''
          ? null
          : { ...base, between: [end(next[0]), end(next[1])] },
      );
    };
    const input = (i: 0 | 1) => (
      <Input
        size="sm"
        type={date ? 'date' : 'number'}
        placeholder={t(i ? 'search.to' : 'search.from')}
        value={ends[i]}
        onChange={(e) => {
          const next: [string, string] = [...ends];
          next[i] = e.target.value;
          setEnds(next);
        }}
        onBlur={() => commit(ends)}
        sx={TOUCH_INPUT}
        onKeyDown={(e) => e.key === 'Enter' && commit(ends)}
        slotProps={{
          input: {
            'aria-label': t('search.rangeInput', {
              field: field.label,
              end: t(i ? 'search.to' : 'search.from'),
            }),
            // Integers step by one; numbers take any decimals.
            step: field.dataType === 'integer' ? 1 : 'any',
          },
        }}
      />
    );
    body = (
      <>
        <Stack direction="row" spacing={1}>
          {input(0)}
          {input(1)}
        </Stack>
        {noValue}
      </>
    );
  }
  return (
    <Stack spacing={1}>
      {body}
      {removable && (
        <>
          <Divider />
          <RemoveButton onClick={() => onChange(null)} />
        </>
      )}
    </Stack>
  );
}

function RemoveButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      size="sm"
      variant="plain"
      color="neutral"
      onClick={onClick}
      sx={TAP}
    >
      {t('search.remove')}
    </Button>
  );
}

function ScopeSection({
  scope,
  onChange,
  projects,
  prefix,
}: {
  scope: SearchState['projects'];
  onChange: (projects: SearchState['projects']) => void;
  projects: ProjectListing[];
  prefix: string;
}) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  return (
    <Stack spacing={1}>
      <RadioGroup
        size="sm"
        sx={RADIOS}
        value={
          scope === 'this' && !choosing
            ? 'this'
            : scope === 'all'
              ? 'all'
              : 'some'
        }
        onChange={(e) => {
          setChoosing(e.target.value === 'some');
          if (e.target.value === 'this') onChange('this');
          if (e.target.value === 'all') onChange('all');
        }}
      >
        <Radio value="this" label={t('search.scopeThis')} />
        <Radio value="all" label={t('search.scopeAll')} />
        <Radio value="some" label={t('search.scopeChoose')} />
      </RadioGroup>
      {(choosing || Array.isArray(scope)) && (
        <>
          <Divider />
          <CheckList
            find={t('search.findProject')}
            items={projects.map((p) => plain(p.prefix, p.name))}
            selected={
              scope === 'this'
                ? [prefix]
                : scope === 'all'
                  ? projects.map((p) => p.prefix)
                  : scope
            }
            onChange={(chosen) => {
              if (!chosen.length) return;
              onChange(
                chosen.length === 1 && chosen[0] === prefix ? 'this' : chosen,
              );
            }}
            emptyText={t('search.noProjects')}
          />
        </>
      )}
    </Stack>
  );
}

function StateSection({
  states,
  menu,
  several,
  toggle,
}: {
  /** The states and `@category` values chosen. */
  states: string[];
  menu: ReturnType<typeof stateMenu>;
  several: boolean;
  toggle: (values: string[], on: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <List size="sm" sx={TAP_ROWS}>
      {menu.anyOf.map((category) => (
        <ListItem key={category}>
          <Checkbox
            size="sm"
            label={
              <Stack direction="row" spacing={1} alignItems="center">
                <StateDot category={category} />
                <span>{t(`search.anyCategory.${category}`)}</span>
              </Stack>
            }
            checked={states.includes(categoryValue(category))}
            onChange={(e) =>
              toggle([categoryValue(category)], e.target.checked)
            }
          />
        </ListItem>
      ))}
      {menu.anyOf.length > 0 && <ListDivider />}
      {menu.groups.map(({ category, names }) => {
        const ticked = names.filter((n) => states.includes(n)).length;
        const heading = (
          <Stack direction="row" spacing={1} alignItems="center">
            <StateDot category={category} />
            <span>{categoryName(t, category)}</span>
          </Stack>
        );
        return (
          <ListItem nested key={category}>
            {several ? (
              <ListSubheader>{heading}</ListSubheader>
            ) : (
              // One project: the heading ticks every state under it.
              <Box
                sx={{
                  px: 'var(--ListItem-paddingX)',
                  minHeight: 'var(--ListItem-minHeight)',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <Checkbox
                  size="sm"
                  label={heading}
                  checked={ticked === names.length}
                  indeterminate={ticked > 0 && ticked < names.length}
                  onChange={(e) => toggle(names, e.target.checked)}
                  sx={{ fontWeight: 'lg' }}
                />
              </Box>
            )}
            <List size="sm" sx={several ? TAP_ROWS : { ...TAP_ROWS, pl: 3.5 }}>
              {names.map((name) => (
                <ListItem key={name}>
                  <Checkbox
                    size="sm"
                    label={name}
                    checked={states.includes(name)}
                    onChange={(e) => toggle([name], e.target.checked)}
                  />
                </ListItem>
              ))}
            </List>
          </ListItem>
        );
      })}
    </List>
  );
}

/** What a set filter reads as in the sheet: its value, or Any. */
const valueOr = (t: TFunction, values: string[]) =>
  values.length ? values.join(', ') : t('search.any');

/** A focus ring for a button drawn as text. */
const TEXT_BUTTON = {
  all: 'unset',
  boxSizing: 'border-box',
  cursor: 'pointer',
  '&:focus-visible': {
    outline: '2px solid',
    outlineColor: 'var(--joy-palette-focusVisible)',
    outlineOffset: 2,
  },
} as const;

export function FilterBar({
  state,
  onChange,
  options,
  projects,
  prefix,
  projectName,
  several,
  total,
}: {
  state: SearchState;
  /** Applies a change of the filters; paging starts again. */
  onChange: (next: Partial<SearchState>) => void;
  options?: SearchFilterOptions;
  /** The projects the user may read. */
  projects: ProjectListing[];
  prefix: string;
  projectName: (prefix: string) => string;
  several: boolean;
  /** How many cards the filters find, once known. */
  total?: number;
}) {
  const { t } = useTranslation();
  // A phone gets one sheet with every filter instead of the chips.
  const sheets = useSheets();
  const [sheetOpen, setSheetOpen] = useState(false);
  // A field picked from More filters that has no value yet.
  const [draft, setDraft] = useState<{ type: string; field: FieldOption }>();

  const scope = state.projects;
  const scopeLabel =
    scope === 'this'
      ? t('search.scopeThis')
      : scope === 'all'
        ? t('search.scopeAll')
        : scope.length === 1
          ? projectName(scope[0])
          : t('search.scopeSome', { count: scope.length });

  const typeLabel = (name: string) =>
    options?.cardTypes.find((o) => o.value === name)?.label ?? name;
  const typeLabels = state.types.map(typeLabel);
  const cardTypes = [...(options?.cardTypes ?? [])]
    .map((o) => ({ ...plain(o.value, o.label), group: o.value.split('/')[0] }))
    .sort(
      (a, b) => a.group.localeCompare(b.group) || a.text.localeCompare(b.text),
    );
  const setTypes = (types: string[]) =>
    onChange({
      types,
      // Fields belong to one card type; another choice drops them.
      fields:
        types.length === 1 &&
        state.types.length === 1 &&
        types[0] === state.types[0]
          ? state.fields
          : [],
    });

  const menu = stateMenu(options?.states ?? [], several);
  const stateLabels = state.states.map((value) => {
    const category = categoryOf(value);
    return category ? t(`search.anyCategoryLabel.${category}`) : value;
  });
  const toggle = (values: string[], on: boolean) =>
    onChange({
      states: on
        ? [...new Set([...state.states, ...values])]
        : state.states.filter((s) => !values.includes(s)),
    });

  const oneType = state.types.length === 1 ? state.types[0] : undefined;
  const fields = [...(oneType ? (options?.fields ?? []) : [])]
    .filter((f) => CONTROLLED.includes(f.dataType))
    .sort((a, b) => a.label.localeCompare(b.label));
  const fieldOf = (filter: FieldFilter) =>
    fields.find(
      (f) => f.value === filter.name && f.dataType === filter.dataType,
    );
  const filterOf = (field: FieldOption) =>
    state.fields.find(
      (f) => f.name === field.value && f.dataType === field.dataType,
    );
  const shownDraft =
    draft &&
    draft.type === oneType &&
    !state.fields.some((f) => f.name === draft.field.value)
      ? draft.field
      : undefined;
  const setField = (old: FieldFilter | undefined, next: FieldFilter | null) => {
    // A draft that gets a value keeps its chip, and shownDraft hides it once
    // the filter is in the URL; only removing the filter drops the draft.
    if (!next && (!old || draft?.field.value === old.name)) setDraft(undefined);
    if (!old && !next) return;
    const rest = state.fields.filter((f) => f !== old);
    onChange({ fields: next ? [...rest, next] : rest });
  };

  const count =
    (scope !== 'this' ? 1 : 0) +
    (state.types.length ? 1 : 0) +
    (state.states.length ? 1 : 0) +
    (state.labels.length ? 1 : 0) +
    state.fields.length;
  const clearAll = () => {
    setDraft(undefined);
    onChange({
      projects: 'this',
      types: [],
      states: [],
      labels: [],
      fields: [],
    });
  };

  // The panels' contents, shared by the dropdowns and the sheet.
  const scopeSection = (
    <ScopeSection
      scope={scope}
      onChange={(projects) => onChange({ projects })}
      projects={projects}
      prefix={prefix}
    />
  );
  const typeSection = (
    <CheckList
      find={t('search.findCardType')}
      items={cardTypes}
      selected={state.types}
      onChange={setTypes}
      emptyText={t('search.noCardTypes')}
    />
  );
  const stateSection = (
    <StateSection
      states={state.states}
      menu={menu}
      several={several}
      toggle={toggle}
    />
  );
  const labelsSection = (
    <CheckList
      items={[...(options?.labels ?? [])]
        .sort((a, b) => a.label.localeCompare(b.label))
        .map((o) => plain(o.value, o.label))}
      selected={state.labels}
      onChange={(labels) => onChange({ labels })}
      emptyText={t('search.noLabels')}
    />
  );
  const hint = t('search.moreFiltersHint');

  if (sheets) {
    const fieldName = (filter: FieldFilter) =>
      fieldOf(filter)?.label ?? filter.name;
    const parts = [
      ...(scope !== 'this' ? [[t('search.projects'), scopeLabel]] : []),
      ...(typeLabels.length
        ? [[t('search.cardType'), typeLabels.join(', ')]]
        : []),
      ...(stateLabels.length
        ? [[t('search.state'), stateLabels.join(', ')]]
        : []),
      ...(state.labels.length
        ? [[t('search.labels'), state.labels.join(', ')]]
        : []),
      ...state.fields.map((filter) => [
        fieldName(filter),
        fieldFilterValue(t, filter, fieldOf(filter)),
      ]),
    ].map(([name, values]) => t('search.summary', { name, values }));
    // Field filters of another card type, as from a link, can only be removed.
    const orphans = state.fields.filter((filter) => !fieldOf(filter));
    const rows: (SheetRow | SheetNote)[] = [
      {
        key: 'scope',
        name: t('search.projects'),
        value: scopeLabel,
        set: scope !== 'this',
        content: scopeSection,
      },
      {
        key: 'type',
        name: t('search.cardType'),
        value: valueOr(t, typeLabels),
        set: typeLabels.length > 0,
        content: typeSection,
      },
      {
        key: 'state',
        name: t('search.state'),
        value: valueOr(t, stateLabels),
        set: stateLabels.length > 0,
        content: stateSection,
      },
      {
        key: 'labels',
        name: t('search.labels'),
        value: valueOr(t, state.labels),
        set: state.labels.length > 0,
        content: labelsSection,
      },
      oneType
        ? {
            key: 'fields',
            note: fields.length
              ? t('search.fieldsOf', { type: typeLabel(oneType) })
              : t('search.noFields'),
          }
        : { key: 'fields', note: hint },
      ...fields.map((field) => {
        const filter = filterOf(field);
        return {
          key: `field:${field.value}|${field.dataType}`,
          name: field.label,
          value: filter ? fieldFilterValue(t, filter, field) : t('search.any'),
          set: !!filter,
          content: (
            <FieldPanel
              field={field}
              filter={filter}
              onChange={(next) => setField(filter, next)}
              removable={false}
            />
          ),
        };
      }),
      ...orphans.map((filter) => ({
        key: `field:${filter.name}|${filter.dataType}`,
        name: filter.name,
        value: fieldFilterValue(t, filter),
        set: true,
        content: <RemoveButton onClick={() => setField(filter, null)} />,
      })),
    ];
    const openSheet = () => setSheetOpen(true);
    return (
      <Stack spacing={1}>
        <Stack direction="row" alignItems="center" spacing={1}>
          <Button
            size="sm"
            variant={count ? 'soft' : 'outlined'}
            color={count ? 'primary' : 'neutral'}
            startDecorator={<FilterListIcon />}
            aria-haspopup="dialog"
            aria-expanded={sheetOpen}
            onClick={openSheet}
            sx={TAP}
          >
            {count ? t('search.filtersCount', { count }) : t('search.filters')}
          </Button>
          {count > 0 && (
            <Button
              size="sm"
              variant="plain"
              color="neutral"
              onClick={clearAll}
              sx={TAP}
            >
              {t('clear')}
            </Button>
          )}
          <Box sx={{ flex: 1 }} />
          {total !== undefined && (
            <Typography level="body-xs" sx={{ color: 'text.tertiary' }}>
              {t('search.cardCount', { count: total })}
            </Typography>
          )}
        </Stack>
        {parts.length > 0 && (
          <Typography
            component="button"
            type="button"
            level="body-sm"
            aria-haspopup="dialog"
            onClick={openSheet}
            sx={{ ...TEXT_BUTTON, color: 'text.secondary' }}
          >
            {parts.join(' · ')}
          </Typography>
        )}
        <FilterSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          rows={rows}
          onClearAll={clearAll}
          showLabel={
            total === undefined
              ? t('search.showResults')
              : t('search.showCards', { count: total })
          }
        />
      </Stack>
    );
  }

  return (
    <Stack direction="row" alignItems="flex-start">
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        sx={{ flex: 1, minWidth: 0, flexWrap: 'wrap' }}
      >
        <FilterButton label={scopeLabel} active={scope !== 'this'} width={300}>
          {scopeSection}
        </FilterButton>
        <FilterButton
          label={summary(t, t('search.cardType'), typeLabels, 1)}
          active={state.types.length > 0}
        >
          {typeSection}
        </FilterButton>
        <FilterButton
          label={summary(t, t('search.state'), stateLabels, 2)}
          active={state.states.length > 0}
        >
          {stateSection}
        </FilterButton>
        <FilterButton
          label={summary(t, t('search.labels'), state.labels, 2)}
          active={state.labels.length > 0}
        >
          {labelsSection}
        </FilterButton>
        <FilterButton
          label={t('search.moreFilters')}
          disabled={!oneType}
          width={300}
        >
          {(close) =>
            fields.length ? (
              <List size="sm" sx={TAP_ROWS}>
                {fields
                  .filter((f) => !state.fields.some((x) => x.name === f.value))
                  .map((field) => (
                    <ListItem key={field.value}>
                      <ListItemButton
                        onClick={() => {
                          close();
                          setDraft({ type: oneType!, field });
                        }}
                      >
                        <Typography level="body-sm" sx={{ flex: 1 }}>
                          {field.label}
                        </Typography>
                        <Typography level="body-xs">
                          {t(`dataTypes.${field.dataType}`)}
                        </Typography>
                      </ListItemButton>
                    </ListItem>
                  ))}
              </List>
            ) : (
              <Typography level="body-sm" sx={{ p: 1, color: 'text.tertiary' }}>
                {t('search.noFields')}
              </Typography>
            )
          }
        </FilterButton>
        {[
          ...state.fields.map((filter) => ({
            filter,
            field: fieldOf(filter),
          })),
          ...(shownDraft ? [{ filter: undefined, field: shownDraft }] : []),
        ].map(({ filter, field }) => (
          // A draft keeps its key once it has a value, so its panel stays open.
          <FilterButton
            key={
              filter
                ? `${filter.name}|${filter.dataType}`
                : `${field!.value}|${field!.dataType}`
            }
            label={filter ? fieldFilterLabel(t, filter, field) : field!.label}
            active
            defaultOpen={!filter}
          >
            {field ? (
              <FieldPanel
                field={field}
                filter={filter}
                onChange={(next) => setField(filter, next)}
              />
            ) : (
              <RemoveButton onClick={() => setField(filter, null)} />
            )}
          </FilterButton>
        ))}
        {!oneType && (
          <Typography level="body-xs" sx={{ alignSelf: 'center' }}>
            {hint}
          </Typography>
        )}
      </Stack>
      {count > 0 && (
        <Button
          size="sm"
          variant="plain"
          color="neutral"
          onClick={clearAll}
          sx={{
            // As tall as the chips: their 24px icon, padding and border.
            minHeight: 34,
            ...TAP,
            flexShrink: 0,
          }}
        >
          {t('search.clearFilters')}
        </Button>
      )}
    </Stack>
  );
}
