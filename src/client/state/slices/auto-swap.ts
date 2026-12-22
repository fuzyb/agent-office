import type { AutoSwapState } from '../../../shared/protocol';
import type { Slice } from '../store';

declare module '../store' {
  interface Store {
    /** Whether the office replaces a worker whose session has grown long, and past what (⚙️ Settings). */
    autoSwap: AutoSwapState;
  }
  interface Topics {
    autoSwap: true;
  }
}

const OFF: AutoSwapState = { on: false, chiefLimit: 250_000, deskLimit: 200_000 };

export const autoSwap: Slice = {
  init(s) {
    s.autoSwap = { ...OFF };
  },
  on: {
    welcome(s, m) {
      s.autoSwap = m.autoSwap ?? { ...OFF };
      return ['autoSwap'];
    },
    autoSwap(s, m) {
      s.autoSwap = m.state;
      return ['autoSwap'];
    },
  },
};
