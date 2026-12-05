// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import {
  Button,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Link as JoyLink,
  List,
  ListItem,
  Typography,
} from '@mui/joy';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import CloseIcon from '@mui/icons-material/Close';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ReportEntry } from '@/lib/slices/changesetUpdate';
import { useDateFormat } from '@/lib/hooks/changeset';
import { ReviewAlert } from './ReviewAlert';

const REPORT = 'changeset.update.report';

/**
 * The report of an update that completed: how many changes it replayed,
 * what it left out, what the user decided, and the policy checks that fail
 * now and passed before, each with a way to its card.
 */
export function UpdateReport({
  entry,
  basePath,
  titleOf,
  onClose,
  onReview,
}: {
  entry: ReportEntry;
  /** The app URL of the changeset's pages. */
  basePath: string;
  titleOf: (key: string) => string;
  onClose: () => void;
  onReview: () => void;
}) {
  const { t } = useTranslation();
  const { counts, policyChecks } = entry.report;
  const decided = counts.applied + counts.skipped;
  return (
    <>
      <DialogTitle id="update-report-title" component="h2">
        {t(`${REPORT}.title`)}
      </DialogTitle>
      {/* Full width, as when it is a child of the dialog itself. */}
      <Divider inset="context" />
      <DialogContent sx={{ gap: 2 }} data-cy="updateReport">
        <Typography level="body-md" textColor="text.secondary">
          {t(`${REPORT}.intro`)}
        </Typography>
        <List
          size="sm"
          marker="disc"
          sx={{ '--ListItem-paddingY': 0, gap: 0.5, color: 'text.secondary' }}
        >
          <ListItem>
            {t(`${REPORT}.replayed`, {
              count: counts.replayed,
              asRecorded: counts.asRecorded,
            })}
          </ListItem>
          {counts.alreadyInProject > 0 && (
            <ListItem>
              {t(`${REPORT}.alreadyInProject`, {
                count: counts.alreadyInProject,
              })}
            </ListItem>
          )}
          {decided > 0 && (
            <ListItem>
              {t(`${REPORT}.decided`, {
                count: decided,
                applied: counts.applied,
                skipped: counts.skipped,
              })}
            </ListItem>
          )}
        </List>
        {policyChecks.length > 0 && (
          <ReviewAlert
            color="warning"
            icon={<WarningAmberIcon />}
            title={t(`${REPORT}.checks`, { count: policyChecks.length })}
            cy="updateReportChecks"
          >
            {policyChecks.map((check) => (
              <div key={`${check.card}-${check.category}-${check.title}`}>
                {t(`${REPORT}.checkFails`, {
                  card: titleOf(check.card),
                  title: check.title,
                })}{' '}
                <JoyLink
                  component={Link}
                  to={`${basePath}/cards/${encodeURIComponent(check.card)}`}
                  onClick={onClose}
                  level="body-sm"
                >
                  {t(`${REPORT}.goToCard`)}
                </JoyLink>
              </div>
            ))}
          </ReviewAlert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onReview} data-cy="reviewUpdateButton">
          {t(`${REPORT}.review`)}
        </Button>
        <Button variant="plain" color="neutral" onClick={onClose}>
          {t(`${REPORT}.close`)}
        </Button>
      </DialogActions>
    </>
  );
}

/**
 * The report of the last update on the review page, one click away from
 * its dialog until the user closes it.
 */
export function UpdateReportAlert({
  entry,
  onShow,
  onDismiss,
}: {
  entry: ReportEntry;
  onShow: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const { parts } = useDateFormat();
  const { counts, policyChecks } = entry.report;
  const replayed = t(`${REPORT}.alertReplayed`, { count: counts.replayed });
  const summary =
    policyChecks.length > 0
      ? t(`${REPORT}.alertChecks`, { replayed, count: policyChecks.length })
      : t(`${REPORT}.alertNoChecks`, { replayed });
  return (
    <ReviewAlert
      color="success"
      icon={<CheckCircleOutlineIcon />}
      cy="updateReportAlert"
      action={
        <IconButton
          size="sm"
          variant="plain"
          color="neutral"
          aria-label={t(`${REPORT}.closeAlert`)}
          onClick={onDismiss}
        >
          <CloseIcon />
        </IconButton>
      }
    >
      {t(`${REPORT}.alert`, { ...parts(entry.at), summary })}{' '}
      <JoyLink
        component="button"
        type="button"
        level="body-sm"
        onClick={onShow}
        sx={{ verticalAlign: 'baseline' }}
      >
        {t(`${REPORT}.show`)}
      </JoyLink>
    </ReviewAlert>
  );
}
