import type { CodeStackState } from '../../../shared/protocol';
import type { Slice } from '../store';

declare module '../store' {
  interface Store {
    /** How much text each floor's repository holds on its main branch (the code stack, server/codestack.ts). */
    codeStack: CodeStackState;
  }
  interface Topics {
    codestack: true;
  }
}

/** The code stack: every floor's count, sent again whenever one changes (and fetched on arrival: features/codestack). */
export const codeStack: Slice = {
  init(s) {
    s.codeStack = { floors: [], day: '' };
  },
  on: {
    codestack(s, m) {
      s.codeStack = m.state;
      return ['codestack'];
    },
  },
};
