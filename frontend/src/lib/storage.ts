// localStorage can be missing or throw (private mode, sandboxed frames,
// storage disabled). Every read and write goes through here and degrades to
// an in-memory map, so the app keeps working, just without persistence.

const memory = new Map<string, string>();

function ls(): Storage | null {
  try {
    const s = globalThis.localStorage;
    const k = "__ss_probe__";
    s.setItem(k, k);
    s.removeItem(k);
    return s;
  } catch {
    return null;
  }
}

const backing = ls();

export const storage = {
  getItem(k: string): string | null {
    try {
      return backing ? backing.getItem(k) : (memory.get(k) ?? null);
    } catch {
      return memory.get(k) ?? null;
    }
  },
  setItem(k: string, v: string) {
    try {
      if (backing) backing.setItem(k, v);
      else memory.set(k, v);
    } catch {
      memory.set(k, v);
    }
  },
  removeItem(k: string) {
    try {
      backing?.removeItem(k);
    } catch {
      /* ignore */
    }
    memory.delete(k);
  },
};
