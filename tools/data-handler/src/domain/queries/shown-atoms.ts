// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The shown atoms of one predicate. */
export interface ShownPredicate {
  /** `name/arity`, or `(terms)` for shown terms that are not atoms with arguments. */
  predicate: string;
  /** How many atoms of it the answer has, also when some are left out. */
  count: number;
  atoms: string[];
}

/** What a logic program shows, grouped by predicate. */
export interface ShownAtoms {
  /** The groups, sorted by predicate. */
  shown: ShownPredicate[];
  /** How many atoms the answer has in all. */
  shownCount: number;
  /** How many predicates the answer has in all, also when some are left out. */
  predicateCount: number;
  /** Whether atoms or predicates were left out of `shown` to bound its size. */
  truncated: boolean;
}

/** How many atoms, and how many characters, `shown` keeps. */
export interface ShownLimits {
  atoms: number;
  /** Characters of the atoms and the groups together. */
  chars: number;
  /** Characters a group costs besides its predicate and atoms. */
  groupChars: number;
}

// What an answer may hold so that it fits in an agent's context with room
// to spare: about 10k tokens.
const SHOWN_LIMITS: ShownLimits = { atoms: 500, chars: 30_000, groupChars: 60 };

// The group of shown constants, strings, numbers and tuples.
const TERMS_GROUP = '(terms)';

/**
 * Groups the shown atoms of a logic program's answer by predicate, both
 * sorted. Keeps at most `limits` of them, filling the smallest groups
 * first, so a count or other single atom is kept when a large group is cut.
 * Each group keeps the first of its atoms, and no atom is kept after the
 * first one cut. A group whose predicate no longer fits is left out. The
 * counts stay complete.
 * @param answers The answer's lines; a line may hold several atoms.
 */
export function groupShownAtoms(
  answers: string[],
  limits: ShownLimits = SHOWN_LIMITS,
): ShownAtoms {
  const atoms = new Set(
    answers
      .flatMap((answer) => answer.split('\n'))
      .map((atom) => atom.trim())
      .filter((atom) => atom.length > 0),
  );
  const groups = new Map<string, ShownPredicate>();
  for (const atom of atoms) {
    const predicate = groupOf(atom);
    let group = groups.get(predicate);
    if (!group) {
      group = { predicate, count: 0, atoms: [] };
      groups.set(predicate, group);
    }
    group.count++;
    group.atoms.push(atom);
  }

  const shown: ShownPredicate[] = [];
  let kept = 0;
  let chars = 0;
  let truncated = false;
  for (const group of [...groups.values()].sort((a, b) => a.count - b.count)) {
    const cost = group.predicate.length + limits.groupChars;
    if (chars + cost > limits.chars) {
      truncated = true;
      continue;
    }
    chars += cost;
    shown.push(group);
    const sorted = group.atoms.sort();
    group.atoms = [];
    for (const atom of sorted) {
      if (
        truncated ||
        kept >= limits.atoms ||
        chars + atom.length > limits.chars
      ) {
        truncated = true;
        break;
      }
      group.atoms.push(atom);
      kept++;
      chars += atom.length;
    }
  }
  shown.sort((a, b) => (a.predicate < b.predicate ? -1 : 1));
  return {
    shown,
    shownCount: atoms.size,
    predicateCount: groups.size,
    truncated,
  };
}

// `name/arity` of an atom with arguments, such as `p(a,"b,c",f(x))` or the
// classically negated `-p(a)` (`-p/1`); the
// terms group for anything else a `#show T : ...` shows, which would
// otherwise form one group each.
function groupOf(atom: string): string {
  const open = atom.indexOf('(');
  const name = atom.slice(0, open);
  if (open <= 0 || !/^-?_*[a-z]/.test(name)) {
    return TERMS_GROUP;
  }
  return `${name}/${arity(atom.slice(open + 1, atom.lastIndexOf(')')))}`;
}

// Counts the arguments of an argument list, skipping strings and nested terms.
function arity(args: string): number {
  let depth = 0;
  let count = 1;
  let inString = false;
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) count++;
  }
  return count;
}
