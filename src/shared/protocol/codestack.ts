// The code stack (I9): how much text each floor's repository holds on its main branch, for the
// Commander view's card and the tablets by each island's obelisk (see shared/codestack.ts for the paper).

/** One floor's count. */
export interface CodeStackFloor {
  /** The floor's id and name. */
  id: string;
  name: string;
  /** Which branch was counted (`origin/main`, or `main` without an origin), and at which commit. */
  ref?: string;
  commit?: string;
  /** Lines of text, and how many files they're in (lock files and binaries left out). */
  lines: number;
  files: number;
  /** Lines at the start of today (the office's day), from the floor's snapshot: the "today" change is `lines - todayStart`. */
  todayStart: number;
  /** When it was last counted (ms since epoch); 0 before the first count. */
  countedAt: number;
  /** Why it couldn't be counted (not a git repository, no main branch…). */
  error?: string;
}

/** Every floor's, in the building's order. */
export interface CodeStackState {
  floors: CodeStackFloor[];
  /** The day `todayStart` is for, YYYY-MM-DD on the office's machine. */
  day: string;
}

export type CodeStackServerMsg = { t: 'codestack'; state: CodeStackState };
