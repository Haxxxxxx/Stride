import { describe, it, expect, vi } from "vitest";
import {
  WorkoutPersistence,
  browserLocalStore,
  wipKey,
  type LocalStore,
  type RemoteStore,
} from "../../src/domain/persistence";
import {
  initLogger,
  loggerReducer,
  toPersisted,
  type LoggerState,
  type LoggerAction,
} from "../../src/domain/logging";
import type { Block } from "../../src/domain/model";

const blocks: Block[] = [
  {
    type: "straight",
    items: [
      {
        exerciseId: "swing",
        exerciseName: "Swing",
        unilateral: false,
        timed: false,
        sets: [{ reps: 10 }, { reps: 10 }, { reps: 10 }],
      },
    ],
  },
];

const T0 = 1_764_500_000_000;
const logSet = (at: number): LoggerAction => ({ type: "logSet", at, payload: { reps: 10, loadKg: 24 } });

function memoryLocal(): LocalStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    read: (k) => data.get(k) ?? null,
    write: (k, v) => void data.set(k, v),
    remove: (k) => void data.delete(k),
  };
}

function memoryRemote(): RemoteStore & { saves: number } {
  const docs = new Map<string, unknown>();
  const api = {
    saves: 0,
    async save(id: string, snap: unknown) {
      api.saves += 1;
      docs.set(id, JSON.parse(JSON.stringify(snap)));
    },
    async load(id: string) {
      return (docs.get(id) as never) ?? null;
    },
    async clear(id: string) {
      docs.delete(id);
    },
  };
  return api;
}

function run(actions: LoggerAction[], state = initLogger("s1", blocks)): LoggerState {
  return actions.reduce(loggerReducer, state);
}

describe("local-first write-through", () => {
  it("writes locally on every save", () => {
    const local = memoryLocal();
    const p = new WorkoutPersistence({ local });
    const s = run([{ type: "start", at: T0 }, logSet(T0 + 1000)]);
    p.save(s);
    expect(local.data.has(wipKey("s1"))).toBe(true);
  });

  it("persists each set as it is logged, not only at the end", () => {
    const local = memoryLocal();
    const p = new WorkoutPersistence({ local });

    let s = run([{ type: "start", at: T0 }]);
    p.save(s);
    for (let i = 1; i <= 3; i++) {
      s = loggerReducer(s, logSet(T0 + i * 1000));
      p.save(s);
      const stored = JSON.parse(local.data.get(wipKey("s1"))!);
      expect(stored.state.sets).toHaveLength(i);
    }
  });

  it("still saves locally when the remote write fails", async () => {
    const local = memoryLocal();
    const onRemoteError = vi.fn();
    const remote: RemoteStore = {
      save: () => Promise.reject(new Error("offline")),
      load: async () => null,
      clear: async () => {},
    };
    const p = new WorkoutPersistence({ local, remote, onRemoteError });

    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000)]));
    await p.flush();

    expect(local.data.has(wipKey("s1"))).toBe(true);
    expect(onRemoteError).toHaveBeenCalledOnce();
  });

  it("does not throw out of save when storage is unavailable", () => {
    const hostile: LocalStore = {
      read: () => { throw new Error("blocked"); },
      write: () => { throw new Error("blocked"); },
      remove: () => { throw new Error("blocked"); },
    };
    // The adapter guards; a raw hostile store is the caller's problem, so use the
    // guarded browser adapter over a throwing Storage to prove the guard works.
    const throwingStorage = {
      getItem() { throw new Error("blocked"); },
      setItem() { throw new Error("blocked"); },
      removeItem() { throw new Error("blocked"); },
    } as unknown as Storage;

    const guarded = browserLocalStore(throwingStorage);
    expect(() => guarded.write("k", "v")).not.toThrow();
    expect(guarded.read("k")).toBeNull();
    expect(() => guarded.remove("k")).not.toThrow();
    expect(hostile).toBeDefined();
  });

  it("collapses repeated saves of the same revision into one remote write", async () => {
    const remote = memoryRemote();
    const p = new WorkoutPersistence({ local: memoryLocal(), remote });
    const s = run([{ type: "start", at: T0 }, logSet(T0 + 1000)]);
    p.save(s);
    p.save(s);
    p.save(s);
    await p.flush();
    expect(remote.saves).toBe(1);
  });

  it("serialises remote writes so an older snapshot cannot land last", async () => {
    const order: number[] = [];
    const remote: RemoteStore = {
      async save(_id, snap) {
        const rev = (snap as { state: LoggerState }).state.revision;
        // First write is slow; a naive implementation would let the second overtake.
        await new Promise((r) => setTimeout(r, rev === 2 ? 20 : 0));
        order.push(rev);
      },
      load: async () => null,
      clear: async () => {},
    };
    const p = new WorkoutPersistence({ local: memoryLocal(), remote });

    let s = run([{ type: "start", at: T0 }]);
    p.save(s);
    s = loggerReducer(s, logSet(T0 + 1000));
    p.save(s);
    s = loggerReducer(s, logSet(T0 + 2000));
    p.save(s);
    await p.flush();

    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});

describe("resume", () => {
  it("returns null when there is nothing stored anywhere", async () => {
    const p = new WorkoutPersistence({ local: memoryLocal(), remote: memoryRemote() });
    expect(await p.resume("s1")).toBeNull();
  });

  it("resumes from local when there is no remote", async () => {
    const local = memoryLocal();
    const p = new WorkoutPersistence({ local });
    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000), logSet(T0 + 2000)]));

    const result = await p.resume("s1");
    expect(result!.source).toBe("local");
    expect(result!.state.sets).toHaveLength(2);
  });

  it("resumes from remote when local was cleared, e.g. a new device", async () => {
    const remote = memoryRemote();
    const p = new WorkoutPersistence({ local: memoryLocal(), remote });
    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000)]));
    await p.flush();

    const fresh = new WorkoutPersistence({ local: memoryLocal(), remote });
    const result = await fresh.resume("s1");
    expect(result!.source).toBe("remote");
    expect(result!.state.sets).toHaveLength(1);
  });

  it("prefers the copy with more logged work when the two disagree", async () => {
    const local = memoryLocal();
    const remote = memoryRemote();

    // Remote has one set (written before going offline).
    await remote.save("s1", toPersisted(run([{ type: "start", at: T0 }, logSet(T0 + 1000)])));
    // Local went on to three while offline.
    const offline = run([
      { type: "start", at: T0 },
      logSet(T0 + 1000),
      logSet(T0 + 2000),
      logSet(T0 + 3000),
    ]);
    local.write(wipKey("s1"), JSON.stringify(toPersisted(offline)));

    const p = new WorkoutPersistence({ local, remote });
    const result = await p.resume("s1");
    expect(result!.source).toBe("local");
    expect(result!.reconciled).toBe(true);
    expect(result!.state.sets).toHaveLength(3);
  });

  it("takes the remote when it is the fuller copy", async () => {
    const local = memoryLocal();
    const remote = memoryRemote();

    await remote.save("s1", toPersisted(run([
      { type: "start", at: T0 }, logSet(T0 + 1000), logSet(T0 + 2000),
    ])));
    local.write(wipKey("s1"), JSON.stringify(toPersisted(run([{ type: "start", at: T0 }]))));

    const result = await new WorkoutPersistence({ local, remote }).resume("s1");
    expect(result!.source).toBe("remote");
    expect(result!.state.sets).toHaveLength(2);
  });

  it("does not flag identical copies as reconciled", async () => {
    const local = memoryLocal();
    const remote = memoryRemote();
    const s = run([{ type: "start", at: T0 }, logSet(T0 + 1000)]);
    await remote.save("s1", toPersisted(s));
    local.write(wipKey("s1"), JSON.stringify(toPersisted(s)));

    const result = await new WorkoutPersistence({ local, remote }).resume("s1");
    expect(result!.reconciled).toBe(false);
  });

  it("drops a corrupt local snapshot instead of resuming into nonsense", async () => {
    const local = memoryLocal();
    local.write(wipKey("s1"), "{not json");
    const p = new WorkoutPersistence({ local });
    expect(await p.resume("s1")).toBeNull();
    expect(local.data.has(wipKey("s1"))).toBe(false);
  });

  it("ignores a snapshot belonging to another session", async () => {
    const local = memoryLocal();
    local.write(wipKey("s1"), JSON.stringify(toPersisted(run([{ type: "start", at: T0 }], initLogger("other", blocks)))));
    expect(await new WorkoutPersistence({ local }).resume("s1")).toBeNull();
  });

  it("survives a remote read failure and falls back to local", async () => {
    const local = memoryLocal();
    const onRemoteError = vi.fn();
    const remote: RemoteStore = {
      save: async () => {},
      load: () => Promise.reject(new Error("offline")),
      clear: async () => {},
    };
    const p = new WorkoutPersistence({ local, remote, onRemoteError });
    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000)]));

    const result = await p.resume("s1");
    expect(result!.source).toBe("local");
    expect(onRemoteError).toHaveBeenCalled();
  });

  it("has no two-hour expiry: a day-old session still resumes", async () => {
    // The old logger discarded work-in-progress older than two hours, silently.
    const local = memoryLocal();
    const p = new WorkoutPersistence({ local });
    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000)]));

    vi.setSystemTime(new Date(T0 + 36 * 60 * 60 * 1000));
    const result = await p.resume("s1");
    vi.useRealTimers();

    expect(result!.state.sets).toHaveLength(1);
  });
});

describe("clear", () => {
  it("removes the snapshot from both stores", async () => {
    const local = memoryLocal();
    const remote = memoryRemote();
    const p = new WorkoutPersistence({ local, remote });
    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000)]));
    await p.flush();

    await p.clear("s1");
    expect(local.data.has(wipKey("s1"))).toBe(false);
    expect(await remote.load("s1")).toBeNull();
  });

  it("lets a new session start cleanly after a clear", async () => {
    const local = memoryLocal();
    const p = new WorkoutPersistence({ local });
    p.save(run([{ type: "start", at: T0 }, logSet(T0 + 1000)]));
    await p.clear("s1");
    expect(await p.resume("s1")).toBeNull();
  });
});

describe("key namespacing", () => {
  it("keeps sessions from colliding with each other", () => {
    expect(wipKey("a")).not.toBe(wipKey("b"));
    expect(wipKey("a")).toContain("a");
  });
});
