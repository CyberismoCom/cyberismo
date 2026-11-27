// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { ReactElement } from 'react';
import React from 'react';

import CheckBox from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlank from '@mui/icons-material/CheckBoxOutlineBlank';

import createDOMPurify from 'dompurify';
import parseReact, { attributesToProps, domToReact } from 'html-react-parser';
import type { DOMNode } from 'html-react-parser';
import { Link } from 'react-router';

import { macroMetadata } from '@cyberismo/model';
import type { RenderedParts } from '@cyberismo/model';

import type { UIMacroName } from '@/components/macros';
import { macros as UImacros } from '@/components/macros';
import Mermaid from '@/components/macros/Mermaid';
import SvgWrapper from '@/components/SvgWrapper';
import { PART_ELEMENT, PART_ID_ATTRIBUTE } from '@/lib/constants';
import { appRoutePath, parseDataAttributes } from '@/lib/utils';

// Derive allowed macro tags from the frontend macro definitions so they survive sanitization
const MACRO_TAGS = Object.values(macroMetadata)
  .map((meta) => meta.tagName.toUpperCase())
  .filter(Boolean) as string[];

const contentPurify = createDOMPurify(window);
contentPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'IFRAME') {
    node.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  }
});

// Card content is prose, and the app has no endpoint for a card to post to, so
// any form that renders is aimed at someone else's server: a phishing surface
// wearing our own origin. DOMPurify's html profile allows all of these.
const FORM_TAGS = [
  'form',
  'input',
  'button',
  'select',
  'option',
  'optgroup',
  'textarea',
  'label',
  'fieldset',
  'legend',
];

const sanitizeOptions = {
  USE_PROFILES: { html: true, svg: true },
  ADD_TAGS: [...MACRO_TAGS, PART_ELEMENT, 'iframe'],
  FORBID_TAGS: FORM_TAGS,
  ADD_ATTR: [
    'options',
    'sandbox',
    'allow',
    'allowfullscreen',
    'frameborder',
    'data-mermaid-code',
  ],
};

// We simply trust that the macro has been validated
// If a validation error occurs, it should also not try to render
const combinedMacros = Object.entries(macroMetadata).map(([key, value]) => ({
  ...value,
  component: UImacros[key as UIMacroName] ?? (() => <>err</>),
}));

function decodeBase64Utf8(encoded: string): string | null {
  try {
    return new TextDecoder().decode(
      Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

/** True if the node is inside the table of contents. */
function insideToc(node: DOMNode): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'tag' && p.name === 'div' && p.attribs.id === 'toc') {
      return true;
    }
  }
  return false;
}

export interface RenderCardHtmlOptions {
  /** The parts the server sent with this content, by id. */
  parts: RenderedParts;
  /** The card key inside of which the content is rendered. */
  macroKey: string;
  /** True if the content is rendered in preview mode. */
  preview?: boolean;
  /** Fallback filename for SVG downloads (usually the card title). */
  downloadName?: string;
}

/**
 * Sanitizes card content HTML and parses it into React elements.
 * Replaces macro tags with their React components and wraps SVG diagrams
 * (graph macros, mermaid blocks) in React-owned SvgWrapper controls.
 */
export function renderCardHtml(html: string, options: RenderCardHtmlOptions) {
  const { macroKey, preview, downloadName, parts } = options;

  // NOTE: Parser is case-insensitive and lower cases all tags and attributes
  // htmlparser2 options cannot be used on the browser
  const occurrences = new Map<string, number>();
  const replaceNode = (node: DOMNode): ReactElement | undefined => {
    if (node.type !== 'tag') {
      return;
    }
    // A part renders only when the server sent it with this content. The
    // table of contents repeats section titles, and a part there renders
    // nothing.
    if (node.name === PART_ELEMENT) {
      const id = node.attribs[PART_ID_ATTRIBUTE];
      if (insideToc(node) || !Object.prototype.hasOwnProperty.call(parts, id)) {
        return <></>;
      }
      const n = occurrences.get(id) ?? 0;
      occurrences.set(id, n + 1);
      const part = parts[id];
      switch (part.kind) {
        case 'macro':
          // A macro without a component renders nothing.
          return Object.prototype.hasOwnProperty.call(UImacros, part.macro) ? (
            React.createElement(UImacros[part.macro as UIMacroName], {
              ...part.options,
              key: `${id}:${n}`,
              macroKey,
              preview,
            })
          ) : (
            <></>
          );
        default: {
          // Every kind has a case: a new kind fails the build here. At run
          // time a kind this app does not know renders nothing.
          const unknown: never = part.kind;
          void unknown;
          return <></>;
        }
      }
    }
    if (node.name === 'a') {
      const href = node.attribs?.href;
      const routePath = href ? appRoutePath(href) : null;
      if (routePath) {
        return (
          <Link to={routePath}>{domToReact(node.children as DOMNode[])}</Link>
        );
      }
    }
    if (node.name === 'i') {
      const checkboxSx = {
        fontSize: '1.25rem',
        verticalAlign: 'middle',
      };
      const className = node.attribs?.class ?? '';
      // The marker classes tell the CSS whether a checklist item is done,
      // for example to draw a checklist with the role "steps" as steps.
      if (className.includes('fa-check-square-o')) {
        return (
          <CheckBox
            className="checklist-marker checklist-marker--checked"
            color="primary"
            sx={checkboxSx}
          />
        );
      }
      if (className.includes('fa-square-o')) {
        return (
          <CheckBoxOutlineBlank
            className="checklist-marker checklist-marker--unchecked"
            sx={{ ...checkboxSx, color: 'text.tertiary' }}
          />
        );
      }
    }
    // A table that scrolls itself has to be display: block, which detaches
    // its width and frame from its columns, so a wrapper does the scrolling.
    if (
      node.name === 'table' &&
      node.attribs?.class?.split(' ').includes('tableblock')
    ) {
      return (
        <div className="tablecontainer">
          <table {...attributesToProps(node.attribs, node.name)}>
            {domToReact(node.children as DOMNode[], { replace: replaceNode })}
          </table>
        </div>
      );
    }
    if (node.name === 'div') {
      // SVG diagrams emitted by the backend (e.g. the graph macro)
      if (node.attribs?.['data-type'] === 'cyberismo-svg-wrapper') {
        return (
          <SvgWrapper downloadName={downloadName}>
            {domToReact(node.children as DOMNode[], { replace: replaceNode })}
          </SvgWrapper>
        );
      }
      // [mermaid] AsciiDoc block placeholders
      if (node.attribs?.['data-mermaid-code'] !== undefined) {
        const code = decodeBase64Utf8(node.attribs['data-mermaid-code']);
        if (code === null) {
          return;
        }
        return <Mermaid code={code} macroKey={macroKey} preview={!!preview} />;
      }
    }
    const macro = combinedMacros.find((m) => m.tagName === node.name);
    if (macro) {
      const attributes = parseDataAttributes(node.attribs);
      // Server markup carries no keys; tag + options + occurrence is stable
      // across re-renders and unaffected by unrelated macros before it.
      const identity = `${macro.tagName}:${node.attribs.options ?? ''}`;
      const n = occurrences.get(identity) ?? 0;
      occurrences.set(identity, n + 1);
      return React.createElement(macro.component, {
        ...attributes,
        key: `${identity}:${n}`,
        macroKey,
        preview,
      });
    }
  };

  return parseReact(contentPurify.sanitize(html, sanitizeOptions), {
    replace: replaceNode,
  });
}
