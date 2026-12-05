// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactNode } from 'react';
import {
  Box,
  Button,
  DialogContent,
  DialogTitle,
  Divider,
  LinearProgress,
  List,
  ListItem,
  Stack,
  Table,
  Typography,
} from '@mui/joy';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutlined';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import DriveFileMoveOutlinedIcon from '@mui/icons-material/DriveFileMoveOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import LinkIcon from '@mui/icons-material/Link';
import { Trans, useTranslation } from 'react-i18next';
import type {
  CardPlace,
  OpKind,
  StopChoice,
  StopQuestion,
} from '@cyberismo/model';
import {
  applyChoice,
  groupDependents,
  opText,
  percentOf,
} from '@/lib/changesetUpdate';
import { useActorName, useDateFormat } from '@/lib/hooks/changeset';
import { getStateColor } from '@/lib/utils';
import { Eyebrow } from '../Eyebrow';
import { ActorMark } from './ActorMark';
import { diffTableSx } from './diffTableSx';
import { PROGRESS_TRACK_SX } from './progressTrackSx';
import { FieldValue } from './FieldDiffTable';

const STOP = 'changeset.update.stop';

/** Looks up what the stop dialog names by key or name. */
export interface StopLookups {
  /** The title of a card, or its key when it has none. */
  titleOf: (key: string) => string;
  /** The label of a field. */
  fieldLabel: (name: string) => string;
  /** The category of a workflow state, for its colour. */
  stateCategory: (state: string) => string | undefined;
}

// The icon of a change, by what it does.
function OpIcon({ kind }: { kind: OpKind }) {
  const sx = { fontSize: 20, color: 'text.tertiary', flex: 'none' };
  switch (kind) {
    case 'cards.create':
    case 'cards.addToTemplate':
    case 'cards.importCsv':
      return <AddCircleOutlineIcon sx={sx} />;
    case 'cards.remove':
      return <DeleteOutlineIcon sx={sx} />;
    case 'cards.move':
      return <DriveFileMoveOutlinedIcon sx={sx} />;
    case 'cards.transition':
      return <ArrowForwardIcon sx={sx} />;
    case 'cards.addLink':
    case 'cards.removeLink':
      return <LinkIcon sx={sx} />;
    default:
      return <EditOutlinedIcon sx={sx} />;
  }
}

/** A workflow state with its colour, as the card page shows a state. */
function StateChip({
  state,
  category,
}: {
  state: string;
  category: string | undefined;
}) {
  return (
    <Box
      component="span"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 1,
        height: 32,
        px: 1.5,
        borderRadius: 'sm',
        bgcolor: 'neutral.softBg',
        typography: 'body-sm',
        fontWeight: 'lg',
        color: 'text.secondary',
      }}
    >
      {state}
      <Box
        component="span"
        aria-hidden
        sx={{
          width: 14,
          height: 14,
          borderRadius: '50%',
          flex: 'none',
          bgcolor: getStateColor(category),
        }}
      />
    </Box>
  );
}

function StateChange({
  from,
  to,
  stateCategory,
}: {
  from: string;
  to: string;
  stateCategory: StopLookups['stateCategory'];
}) {
  const { t } = useTranslation();
  return (
    <Stack
      direction="row"
      alignItems="center"
      gap={1.5}
      role="group"
      aria-label={t(`${STOP}.transitioned.states`, { from, to })}
    >
      <StateChip state={from} category={stateCategory(from)} />
      <ArrowForwardIcon sx={{ color: 'text.tertiary' }} aria-hidden />
      <StateChip state={to} category={stateCategory(to)} />
    </Stack>
  );
}

/** A table of values at the base, in the changeset and in the project. */
function SidesTable({
  rows,
  first,
}: {
  rows: {
    label?: string;
    base: ReactNode;
    mine: ReactNode;
    project: ReactNode;
  }[];
  /** The heading of the column that names each row; none without it. */
  first?: string;
}) {
  const { t } = useTranslation();
  return (
    <Table
      size="sm"
      borderAxis="xBetween"
      data-cy="stopValues"
      sx={{
        ...diffTableSx,
        // The base is where both sides started; the two sides stand out.
        '& tbody td:nth-of-type(1)': { color: 'text.tertiary' },
        '& tbody td:nth-of-type(n+2)': {
          color: 'text.primary',
          fontWeight: 'lg',
        },
      }}
    >
      <thead>
        <tr>
          {first !== undefined && <th scope="col">{first}</th>}
          <th scope="col">{t(`${STOP}.changedInProject.base`)}</th>
          <th scope="col">{t(`${STOP}.changedInProject.mine`)}</th>
          <th scope="col">{t(`${STOP}.changedInProject.project`)}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={row.label ?? index}>
            {first !== undefined && <th scope="row">{row.label}</th>}
            <td>{row.base}</td>
            <td>{row.mine}</td>
            <td>{row.project}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

// The lines of each side of the part of the content that both changed.
function ContentSides({
  hunks,
}: {
  hunks: { base: string[]; mine: string[]; project: string[] }[];
}) {
  const { t } = useTranslation();
  const lines = (side: string[]) => (
    <Box
      component="span"
      sx={{
        display: 'block',
        fontFamily: 'code',
        whiteSpace: 'pre-wrap',
        fontWeight: 'normal',
      }}
    >
      {side.join('\n')}
    </Box>
  );
  return (
    <>
      <SidesTable
        rows={hunks.map((hunk) => ({
          base: lines(hunk.base),
          mine: lines(hunk.mine),
          project: lines(hunk.project),
        }))}
      />
      <Typography level="body-sm" textColor="text.tertiary">
        {t(`${STOP}.changedInProject.contentNote`)}
      </Typography>
    </>
  );
}

// Why the update stopped at a change that the project changed too: the
// values of each side.
function ChangedInProject({
  question,
  lookups,
}: {
  question: StopQuestion;
  lookups: StopLookups;
}) {
  const { t } = useTranslation();
  const { details } = question;
  const has = (value: boolean) =>
    value
      ? t(`${STOP}.changedInProject.has`)
      : t(`${STOP}.changedInProject.hasNot`);
  const place = (value: CardPlace | null) =>
    value === null
      ? t(`${STOP}.changedInProject.missing`)
      : value.card
        ? lookups.titleOf(value.card)
        : t(`${STOP}.changedInProject.topLevel`);

  let headline = question.message;
  let body: ReactNode = null;
  if (details.content && details.content.length > 0) {
    headline = t(`${STOP}.changedInProject.content`);
    body = <ContentSides hunks={details.content} />;
  } else if (details.field) {
    const { field } = details;
    headline = t(`${STOP}.changedInProject.field`);
    body = (
      <SidesTable
        first={t('changeset.reviewPage.detail.field')}
        rows={[
          {
            label: lookups.fieldLabel(field.name),
            base: <FieldValue value={field.base} />,
            mine: <FieldValue value={field.mine} />,
            project: <FieldValue value={field.project} />,
          },
        ]}
      />
    );
  } else if (details.label) {
    const { label } = details;
    body = (
      <SidesTable
        first={t('changeset.reviewPage.detail.field')}
        rows={[
          {
            label: t(`${STOP}.changedInProject.label`, { name: label.name }),
            base: has(label.base),
            mine: has(label.mine),
            project: has(label.project),
          },
        ]}
      />
    );
  } else if (details.link) {
    const { link } = details;
    body = (
      <SidesTable
        first={t('changeset.reviewPage.detail.field')}
        rows={[
          {
            label: t(`${STOP}.changedInProject.link`, {
              linkType: link.linkType,
              card: lookups.titleOf(link.to),
            }),
            base: has(link.base),
            mine: has(link.mine),
            project: has(link.project),
          },
        ]}
      />
    );
  } else if (details.parent) {
    const { parent } = details;
    body = (
      <SidesTable
        first={t('changeset.reviewPage.detail.field')}
        rows={[
          {
            label: t(`${STOP}.changedInProject.parent`),
            base: place(parent.base),
            mine: place(parent.mine),
            project: place(parent.project),
          },
        ]}
      />
    );
  } else if (details.setting) {
    const { setting } = details;
    body = (
      <SidesTable
        first={t('changeset.reviewPage.detail.field')}
        rows={[
          {
            label: t(`${STOP}.changedInProject.setting`, {
              name: setting.name,
            }),
            base: <FieldValue value={setting.base} />,
            mine: <FieldValue value={setting.mine} />,
            project: <FieldValue value={setting.project} />,
          },
        ]}
      />
    );
  }
  return (
    <>
      <Typography level="body-md" textColor="text.primary">
        {headline}
      </Typography>
      {body}
    </>
  );
}

// Why the update stopped at a card that the project transitioned.
function Transitioned({
  question,
  lookups,
}: {
  question: StopQuestion;
  lookups: StopLookups;
}) {
  const { t } = useTranslation();
  const { parts } = useDateFormat();
  const state = question.details.state;
  const name = (value: string | null | undefined) =>
    value ?? t(`${STOP}.transitioned.noState`);
  const [commit] = question.project.commits ?? [];
  return (
    <>
      <Typography level="body-md" textColor="text.primary">
        {t(`${STOP}.transitioned.headline`)}
      </Typography>
      {state && (
        <Stack direction="row" alignItems="center" gap={1.5} flexWrap="wrap">
          <StateChange
            from={name(state.base)}
            to={name(state.project)}
            stateCategory={lookups.stateCategory}
          />
          {commit && (
            <Typography level="body-sm" textColor="text.secondary">
              {t(`${STOP}.transitioned.by`, {
                name: commit.author,
                ...parts(commit.at),
              })}
            </Typography>
          )}
        </Stack>
      )}
      {state && state.mine !== state.base && (
        <Typography level="body-sm" textColor="text.secondary">
          {t(`${STOP}.transitioned.mine`, { state: name(state.mine) })}
        </Typography>
      )}
      <Typography level="body-sm" textColor="text.tertiary">
        {t(`${STOP}.transitioned.note`)}
      </Typography>
    </>
  );
}

// What no longer exists, by what the change needs of it.
function missingHeadline(
  question: StopQuestion,
  t: ReturnType<typeof useTranslation>['t'],
): string {
  const missing = question.details.missing;
  const first = question.ops[0];
  if (!missing) return question.message;
  if (missing.attachment !== undefined) {
    return t(`${STOP}.missing.attachment`, { name: missing.attachment });
  }
  if (missing.resource !== undefined) {
    return t(`${STOP}.missing.resource`, { name: missing.resource });
  }
  if (missing.card === undefined) return question.message;
  // A card that is made cannot be missing itself: what is missing is the
  // card it goes under.
  if (first?.kind === 'cards.create') return t(`${STOP}.missing.parent`);
  if (missing.card === (first?.card?.key ?? question.card)) {
    return t(`${STOP}.missing.card`);
  }
  if (first?.kind === 'cards.move') return t(`${STOP}.missing.parent`);
  if (first?.kind === 'cards.addLink') return t(`${STOP}.missing.linkTarget`);
  return t(`${STOP}.missing.otherCard`);
}

// Why the update stopped at a change that needs what the project removed.
function Missing({
  question,
  lookups,
}: {
  question: StopQuestion;
  lookups: StopLookups;
}) {
  const { t } = useTranslation();
  const { parts } = useDateFormat();
  const missing = question.details.missing;
  const removed = missing?.removed;
  return (
    <>
      <Typography level="body-md" textColor="text.primary">
        {missingHeadline(question, t)}
      </Typography>
      {missing?.card && removed && (
        <Typography level="body-sm" textColor="text.secondary">
          <Trans
            i18nKey={`${STOP}.missing.removed`}
            values={{
              name: removed.author,
              title: missing.title || lookups.titleOf(missing.card),
              key: missing.card,
              ...parts(removed.at),
            }}
            components={{
              title: <span />,
              key: (
                <Typography
                  component="span"
                  level="body-xs"
                  fontFamily="code"
                  textColor="text.tertiary"
                />
              ),
            }}
          />
        </Typography>
      )}
    </>
  );
}

// Why the update stopped at a change that a workflow rule refuses now.
function NotAllowed({
  question,
  lookups,
}: {
  question: StopQuestion;
  lookups: StopLookups;
}) {
  const { t } = useTranslation();
  const transition = question.details.transition;
  return (
    <>
      <Typography level="body-md" textColor="text.primary">
        {t(`${STOP}.notAllowed.headline`)}
      </Typography>
      {transition && (
        <StateChange
          from={transition.from}
          to={transition.to}
          stateCategory={lookups.stateCategory}
        />
      )}
      <Typography level="body-sm" textColor="text.secondary">
        {t(`${STOP}.notAllowed.message`, {
          message: question.refusedBy ?? question.message,
        })}
      </Typography>
      <Typography level="body-sm" textColor="text.tertiary">
        {t(`${STOP}.notAllowed.note`)}
      </Typography>
    </>
  );
}

function Reason({
  question,
  lookups,
}: {
  question: StopQuestion;
  lookups: StopLookups;
}) {
  switch (question.reason) {
    case 'transitioned':
      return <Transitioned question={question} lookups={lookups} />;
    case 'changed-in-project':
      return <ChangedInProject question={question} lookups={lookups} />;
    case 'missing':
      return <Missing question={question} lookups={lookups} />;
    case 'not-allowed':
      return <NotAllowed question={question} lookups={lookups} />;
    default:
      return (
        <Typography level="body-md" textColor="text.primary">
          {question.message}
        </Typography>
      );
  }
}

/**
 * The stop dialog of an update: the change that it stopped at, who made it
 * and when, why it stopped, and the choices. Skipping a change skips the
 * changes that depend on it, which it lists first. "Apply my change" shows
 * only where the reason allows it, and is disabled with why when something
 * refuses it now.
 */
export function UpdateStop({
  question,
  lookups,
  busy,
  onChoose,
  onCancel,
}: {
  question: StopQuestion;
  lookups: StopLookups;
  /** A choice or a cancel is being sent. */
  busy: boolean;
  onChoose: (choice: StopChoice) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const actorName = useActorName();
  const { parts } = useDateFormat();
  const [change, ...later] = question.ops;
  const { step, steps } = question.position;
  const apply = applyChoice(question);
  // When a card, its parent or a link target is missing, the later
  // changes to the same card need it too: Skip names them with the
  // changes that depend on this one, and counts them all.
  const missing = question.reason === 'missing';
  const skippedWith = missing
    ? [...later, ...question.dependents]
    : question.dependents;
  const covered = missing ? [] : later;
  const dependents = groupDependents(skippedWith);
  const groupText = (group: (typeof dependents)[number]) =>
    group.count > 1
      ? t(`${STOP}.dependentMany`, {
          change: opText(t, group),
          count: group.count,
        })
      : opText(t, group);

  return (
    <>
      <DialogTitle id="update-stop-title" component="h2">
        {t(`${STOP}.title`, { step, steps })}
      </DialogTitle>
      {/* Full width, as when it is a child of the dialog itself. */}
      <Divider inset="context" />
      <DialogContent sx={{ gap: 2 }} data-cy="updateStop">
        <Stack gap={0.5}>
          <Stack
            direction="row"
            justifyContent="space-between"
            gap={1}
            flexWrap="wrap"
          >
            <Typography level="body-sm" textColor="text.secondary">
              {t(`${STOP}.paused`, { step, steps })}
            </Typography>
            <Typography level="body-sm" textColor="text.tertiary">
              {t(`${STOP}.after`, { count: Math.max(0, steps - step) })}
            </Typography>
          </Stack>
          <LinearProgress
            determinate
            value={percentOf(step, steps)}
            thickness={6}
            aria-label={t(`${STOP}.paused`, { step, steps })}
            sx={PROGRESS_TRACK_SX}
          />
        </Stack>

        {change && (
          <Stack
            component="section"
            aria-label={t(`${STOP}.theChange`)}
            gap={1}
            sx={{
              border: '1px solid',
              borderColor: 'neutral.outlinedBorder',
              borderRadius: 'sm',
              p: 1.5,
              bgcolor: 'background.body',
            }}
          >
            <Eyebrow>{t(`${STOP}.theChange`)}</Eyebrow>
            <Stack direction="row" alignItems="center" gap={1} flexWrap="wrap">
              <OpIcon kind={change.kind} />
              <Typography level="title-sm" fontWeight="lg">
                {change.summary}
              </Typography>
              {change.card && (
                <>
                  <Typography level="body-sm" textColor="text.secondary">
                    {t(`${STOP}.inCard`, {
                      title: change.card.title || change.card.key,
                    })}
                  </Typography>
                  <Typography
                    level="body-xs"
                    fontFamily="code"
                    textColor="text.tertiary"
                  >
                    {change.card.key}
                  </Typography>
                </>
              )}
            </Stack>
            <Stack direction="row" alignItems="center" gap={0.5}>
              <ActorMark actor={change.actor} size="sm" />
              <Typography level="body-sm" textColor="text.secondary">
                {t(`${STOP}.by`, {
                  name: actorName(change.actor),
                  ...parts(change.at),
                })}
              </Typography>
            </Stack>
          </Stack>
        )}

        <Stack
          component="section"
          aria-label={t(`${STOP}.why`)}
          gap={1}
          data-cy="stopReason"
          data-reason={question.reason}
        >
          <Eyebrow>{t(`${STOP}.why`)}</Eyebrow>
          <Reason question={question} lookups={lookups} />
          {dependents.length > 0 && (
            <Box
              component="details"
              open
              data-cy="stopDependents"
              sx={{ typography: 'body-sm', color: 'text.secondary' }}
            >
              <Box
                component="summary"
                sx={(theme) => ({
                  cursor: 'pointer',
                  color: 'primary.plainColor',
                  borderRadius: 'sm',
                  outline: 'none',
                  [theme.focus.selector]: theme.focus.default,
                })}
              >
                {t(`${STOP}.dependents`, { count: skippedWith.length })}
              </Box>
              <List
                size="sm"
                marker="disc"
                sx={{ '--ListItem-paddingY': 0, mt: 0.5 }}
              >
                {dependents.map((group) => (
                  <ListItem key={`${group.card?.key ?? ''}-${group.summary}`}>
                    {groupText(group)}
                  </ListItem>
                ))}
              </List>
            </Box>
          )}
        </Stack>

        {covered.length > 0 && (
          <Stack direction="row" gap={1} alignItems="flex-start">
            <InfoOutlinedIcon sx={{ color: 'text.tertiary', fontSize: 20 }} />
            <Typography level="body-sm" textColor="text.secondary">
              {t(`${STOP}.covers`, {
                count: covered.length,
                changes: groupDependents(covered).map(groupText).join('; '),
              })}
            </Typography>
          </Stack>
        )}

        {apply === 'refused' && (
          <Typography
            level="body-sm"
            textColor="text.secondary"
            data-cy="applyRefused"
          >
            {t(`${STOP}.applyRefused`, {
              reason: question.refusedBy ?? question.message,
            })}
          </Typography>
        )}

        <Stack direction="row" gap={1} flexWrap="wrap" sx={{ pt: 1 }}>
          <Button
            variant="plain"
            color="neutral"
            onClick={onCancel}
            disabled={busy}
          >
            {t(`${STOP}.cancel`)}
          </Button>
          <Box sx={{ flex: 1 }} />
          <Button
            variant={apply === 'none' ? 'solid' : 'outlined'}
            onClick={() => onChoose('skip')}
            disabled={busy}
            data-cy="skipChangeButton"
          >
            {skippedWith.length > 0
              ? t(`${STOP}.skipWithDependents`, {
                  count: skippedWith.length,
                })
              : t(`${STOP}.skip`)}
          </Button>
          {apply !== 'none' && (
            <Button
              onClick={() => onChoose('apply')}
              disabled={busy || apply === 'refused'}
              data-cy="applyChangeButton"
            >
              {t(`${STOP}.apply`)}
            </Button>
          )}
        </Stack>
      </DialogContent>
    </>
  );
}

export default UpdateStop;
