// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { List, ListItem, Typography } from '@mui/joy';
import { useTranslation } from 'react-i18next';

// How many files an alert names before it says how many more there are.
const FILES_SHOWN = 5;

/** The files that an alert of the review page names, the first few of them. */
export function FileList({ files }: { files: string[] }) {
  const { t } = useTranslation();
  const more = files.length - FILES_SHOWN;
  return (
    <List size="sm" marker="disc" sx={{ '--ListItem-paddingY': 0, mt: 0.5 }}>
      {files.slice(0, FILES_SHOWN).map((file) => (
        <ListItem key={file}>
          <Typography level="body-sm" fontFamily="code" textColor="inherit">
            {file}
          </Typography>
        </ListItem>
      ))}
      {more > 0 && (
        <ListItem>
          {t('changeset.reviewPage.header.moreFiles', { count: more })}
        </ListItem>
      )}
    </List>
  );
}

export default FileList;
