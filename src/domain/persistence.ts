/**
 * Write-through persistence for a live workout.
 *
 * The old logger wrote nothing to Firestore until the session ended, and kept its
 * work-in-progress in localStorage with a two-hour expiry — so closing the app
 * mid-session and coming back the next day lost everything, silently.
 *
 * This keeps two stores in step:
 *   - a **local** snapshot, written synchronously after every action, so a reload
 *     or a hard kill resumes instantly and works offline;
 *   - a **remote** document, written through in the background, so the work
 *     survives losing the device.
 *
 * Both adapters are injected, which keeps the whole policy unit-testable with no
 * Firebase and no browser.
 *
 * The ordering rule: **local first, always.** A remote write can fail, time out or
 * be offline; the local one is what guarantees the acceptance criterion that
 * killing the page loses no logged set.
 */

import {
  toPersisted,
  rehydrate,
  type LoggerState,
  type PersistedLoggerState,
} from "./logging";

export interface LocalStore {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

export interface RemoteStore {
  save(sessionId: string, snapshot: PersistedLoggerState): Promise<void>;
  load(sessionId: string): Promise<PersistedLoggerState | null>;
  clear(sessionId: string): Promise<void>;
}

export interface PersistenceOptions {
  local: LocalStore;
  remote?: RemoteStore;
  /** Called when a remote write fails, so the UI can show an offline state. */
  onRemoteError?: (error: unknown) => void;
  now?: () => number;
}

export const wipKey = (sessionId: string) => `stride.wip.${sessionId}`;

/**
 * A browser `localStorage` adapter that cannot throw.
 *
 * Storage access throws outright in a private window and in some embedded
 * webviews, and returns null when the user has cleared site data. Every call is
 * guarded, and the caller treats a miss as "no snapshot" rather than an error.
 */
export function browserLocalStore(storage?: Storage): LocalStore {
  const get = (): Storage | null => {
    try {
      return storage ?? globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  };
  return {
    read(key) {
      try {
        return get()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    write(key, value) {
      try {
        get()?.setItem(key, value);
      } catch {
        /* quota, private mode, blocked storage — the remote copy is the backstop */
      }
    },
    remove(key) {
      try {
        get()?.removeItem(key);
      } catch {
        /* nothing useful to do */
      }
    },
  };
}

export interface ResumeResult {
  state: LoggerState;
  /** Where the resumed state came from. */
  source: "local" | "remote";
  /** True when local and remote disagreed and the fuller one was chosen. */
  reconciled: boolean;
}

export class WorkoutPersistence {
  private readonly local: LocalStore;
  private readonly remote?: RemoteStore;
  private readonly onRemoteError?: (error: unknown) => void;
  /** Serialises remote writes so an older snapshot cannot land after a newer one. */
  private remoteChain: Promise<void> = Promise.resolve();
  private lastQueuedRevision = -1;

  constructor(opts: PersistenceOptions) {
    this.local = opts.local;
    this.remote = opts.remote;
    this.onRemoteError = opts.onRemoteError;
  }

  /**
   * Record the state after an action.
   *
   * Local write is synchronous and happens first. The remote write is queued and
   * awaited only by callers that care (`flush`), so logging a set never blocks on
   * the network.
   */
  save(state: LoggerState): void {
    const snapshot = toPersisted(state);
    this.local.write(wipKey(state.sessionId), JSON.stringify(snapshot));

    if (!this.remote) return;
    // Skip a remote write for a revision already queued — avoids a burst of
    // redundant writes when several actions land in one tick.
    if (state.revision <= this.lastQueuedRevision) return;
    this.lastQueuedRevision = state.revision;

    const remote = this.remote;
    this.remoteChain = this.remoteChain
      .then(() => remote.save(state.sessionId, snapshot))
      .catch((err) => {
        this.onRemoteError?.(err);
      });
  }

  /** Wait for every queued remote write. Call before navigating away or finishing. */
  async flush(): Promise<void> {
    await this.remoteChain;
  }

  /**
   * Resume a session.
   *
   * Reads both stores and takes whichever holds more logged work. "More work"
   * rather than "newer" is deliberate: a device that went offline mid-session can
   * hold the only copy of several sets while the remote document is both older and
   * — by wall clock — more recently written by another device.
   */
  async resume(sessionId: string): Promise<ResumeResult | null> {
    const localState = this.readLocal(sessionId);

    let remoteState: LoggerState | null = null;
    if (this.remote) {
      try {
        const snapshot = await this.remote.load(sessionId);
        remoteState = snapshot ? rehydrate(snapshot, { sessionId }) : null;
      } catch (err) {
        this.onRemoteError?.(err);
      }
    }

    if (!localState && !remoteState) return null;
    if (localState && !remoteState) return { state: localState, source: "local", reconciled: false };
    if (!localState && remoteState) return { state: remoteState, source: "remote", reconciled: false };

    const l = localState!;
    const r = remoteState!;
    if (l.sets.length === r.sets.length && l.revision === r.revision) {
      return { state: l, source: "local", reconciled: false };
    }
    const localWins = l.sets.length > r.sets.length
      || (l.sets.length === r.sets.length && l.revision >= r.revision);

    return {
      state: localWins ? l : r,
      source: localWins ? "local" : "remote",
      reconciled: true,
    };
  }

  private readLocal(sessionId: string): LoggerState | null {
    const raw = this.local.read(wipKey(sessionId));
    if (!raw) return null;
    try {
      return rehydrate(JSON.parse(raw), { sessionId });
    } catch {
      // Corrupt snapshot — drop it rather than resuming into nonsense.
      this.local.remove(wipKey(sessionId));
      return null;
    }
  }

  /** Clear a finished session's work-in-progress from both stores. */
  async clear(sessionId: string): Promise<void> {
    this.local.remove(wipKey(sessionId));
    this.lastQueuedRevision = -1;
    if (!this.remote) return;
    const remote = this.remote;
    this.remoteChain = this.remoteChain
      .then(() => remote.clear(sessionId))
      .catch((err) => this.onRemoteError?.(err));
    await this.remoteChain;
  }
}
