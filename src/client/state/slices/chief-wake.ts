import type { ChiefWakeState } from '../../../shared/protocol';
import type { Slice } from '../store';

declare module '../store' {
  interface Store {
    /** Whether the office wakes an idle Chief while its floor has work open (⚙️ Settings). */
    chiefWake: ChiefWakeState;
  }
  interface Topics {
    chiefWake: true;
  }
}

export const chiefWake: Slice = {
  init(s) {
    s.chiefWake = { on: false };
  },
  on: {
    welcome(s, m) {
      s.chiefWake = m.chiefWake ?? { on: false };
      return ['chiefWake'];
    },
    chiefWake(s, m) {
      s.chiefWake = m.state;
      return ['chiefWake'];
    },
  },
};
