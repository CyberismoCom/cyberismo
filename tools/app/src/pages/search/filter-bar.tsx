// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

// The results page's filter bar: This project, Card type, State, Labels,
// More filters, one chip per field filter, then Clear filters. Every menu
// lists what `search/filters` offers for the projects in scope.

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
import { StateDot } from '@/components/search/Highlighted';
import {
  COARSE,
  TAP,
  TAP_ROWS,
  TOUCH_INPUT,
  useCoarsePointer,
} from '@/components/search/touch';
import { categoryOf, categoryValue, type FieldFilter } from './url';
import type { SearchState } from './url';
import { stateMenu } from './state-menu';
import { fieldFilterLabel, summary } from './labels';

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
}: {
  field: FieldOption;
  filter?: FieldFilter;
  onChange: (filter: FieldFilter | null) => void;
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
      <Divider />
      <Button
        size="sm"
        variant="plain"
        color="neutral"
        onClick={() => onChange(null)}
        sx={TAP}
      >
        {t('search.remove')}
      </Button>
    </Stack>
  );
}

export function FilterBar({
  state,
  onChange,
  options,
  projects,
  prefix,
  projectName,
  several,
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
}) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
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
  const stateLabel = summary(
    t,
    t('search.state'),
    state.states.map((value) => {
      const category = categoryOf(value);
      return category ? t(`search.anyCategoryLabel.${category}`) : value;
    }),
    2,
  );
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

  const anySet =
    scope !== 'this' ||
    state.types.length +
      state.states.length +
      state.labels.length +
      state.fields.length >
      0;

  const hint = t('search.moreFiltersHint');
  return (
    <Stack spacing={1} sx={{ '&&': { mx: { xs: -2, sm: 0 } } }}>
      <Stack direction="row" alignItems="flex-start">
        {/* On a phone, one row of chips that scrolls sideways and fades at
            its edge; Clear filters stays in view beside it. The fade is laid
            over the row, as a mask would also hide the chips' dropdowns. */}
        <Box
          sx={{
            flex: 1,
            minWidth: 0,
            position: 'relative',
            '&::after': {
              content: { xs: '""', sm: 'none' },
              position: 'absolute',
              top: 0,
              bottom: 0,
              right: 0,
              width: 24,
              pointerEvents: 'none',
              background:
                'linear-gradient(to right, transparent, var(--joy-palette-background-body))',
            },
          }}
        >
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            sx={{
              flexWrap: { xs: 'nowrap', sm: 'wrap' },
              overflowX: { xs: 'auto', sm: 'visible' },
              scrollbarWidth: 'none',
              px: { xs: 2, sm: 0 },
              '& > *': { flexShrink: 0 },
            }}
          >
            <FilterButton
              label={scopeLabel}
              active={scope !== 'this'}
              width={300}
            >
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
                    if (e.target.value === 'this')
                      onChange({ projects: 'this' });
                    if (e.target.value === 'all') onChange({ projects: 'all' });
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
                        onChange({
                          projects:
                            chosen.length === 1 && chosen[0] === prefix
                              ? 'this'
                              : chosen,
                        });
                      }}
                      emptyText={t('search.noProjects')}
                    />
                  </>
                )}
              </Stack>
            </FilterButton>
            <FilterButton
              label={summary(
                t,
                t('search.cardType'),
                state.types.map(typeLabel),
                1,
              )}
              active={state.types.length > 0}
            >
              <CheckList
                find={t('search.findCardType')}
                items={cardTypes}
                selected={state.types}
                onChange={setTypes}
                emptyText={t('search.noCardTypes')}
              />
            </FilterButton>
            <FilterButton label={stateLabel} active={state.states.length > 0}>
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
                      checked={state.states.includes(categoryValue(category))}
                      onChange={(e) =>
                        toggle([categoryValue(category)], e.target.checked)
                      }
                    />
                  </ListItem>
                ))}
                {menu.anyOf.length > 0 && <ListDivider />}
                {menu.groups.map(({ category, names }) => {
                  const ticked = names.filter((n) =>
                    state.states.includes(n),
                  ).length;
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
                      <List
                        size="sm"
                        sx={several ? TAP_ROWS : { ...TAP_ROWS, pl: 3.5 }}
                      >
                        {names.map((name) => (
                          <ListItem key={name}>
                            <Checkbox
                              size="sm"
                              label={name}
                              checked={state.states.includes(name)}
                              onChange={(e) => toggle([name], e.target.checked)}
                            />
                          </ListItem>
                        ))}
                      </List>
                    </ListItem>
                  );
                })}
              </List>
            </FilterButton>
            <FilterButton
              label={summary(t, t('search.labels'), state.labels, 2)}
              active={state.labels.length > 0}
            >
              <CheckList
                items={[...(options?.labels ?? [])]
                  .sort((a, b) => a.label.localeCompare(b.label))
                  .map((o) => plain(o.value, o.label))}
                selected={state.labels}
                onChange={(labels) => onChange({ labels })}
                emptyText={t('search.noLabels')}
              />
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
                      .filter(
                        (f) => !state.fields.some((x) => x.name === f.value),
                      )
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
                  <Typography
                    level="body-sm"
                    sx={{ p: 1, color: 'text.tertiary' }}
                  >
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
                label={
                  filter ? fieldFilterLabel(t, filter, field) : field!.label
                }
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
                  <Button
                    size="sm"
                    variant="plain"
                    color="neutral"
                    onClick={() => setField(filter, null)}
                    sx={TAP}
                  >
                    {t('search.remove')}
                  </Button>
                )}
              </FilterButton>
            ))}
            {!oneType && (
              <Typography
                level="body-xs"
                sx={{
                  alignSelf: 'center',
                  display: { xs: 'none', sm: 'block' },
                }}
              >
                {hint}
              </Typography>
            )}
          </Stack>
        </Box>
        {anySet && (
          <Button
            size="sm"
            variant="plain"
            color="neutral"
            onClick={() => {
              setDraft(undefined);
              setChoosing(false);
              onChange({
                projects: 'this',
                types: [],
                states: [],
                labels: [],
                fields: [],
              });
            }}
            sx={{
              // As tall as the chips: their 24px icon, padding and border.
              minHeight: 34,
              ...TAP,
              flexShrink: 0,
              mr: { xs: 1, sm: 0 },
            }}
          >
            {t('search.clearFilters')}
          </Button>
        )}
      </Stack>
      {!oneType && (
        <Typography
          level="body-xs"
          sx={{ px: 2, display: { xs: 'block', sm: 'none' } }}
        >
          {hint}
        </Typography>
      )}
    </Stack>
  );
}
