import { sameSaveBody, type SavePayload } from "./autosave";
import type { Draft } from "./drafts";

export type Revision = string;

export type Session = { epoch: number; userId: string };

export type SaveFailureKind = "auth" | "conflict" | "tooLarge" | "missing" | "network" | "server";

export type SaveFailure = { kind: SaveFailureKind; message: string };

export type ClassifyResult = SaveFailure | { kind: "ambiguous"; message: string };

export type SaveAck = { revision: Revision };

export type RemotePage = {
  revision: Revision;
  title: string;
  content: unknown[];
  markdown: string;
  plainText: string;
};

export type InFlightSave = {
  payload: SavePayload;
  base: Revision;
  result: Promise<SaveAck>;
};

export type BackgroundSave = {
  userId: string;
  epoch: number;
  documentId: string;
  title: string;
  base: Revision;
  payload: SavePayload;
  opId: number;
  state: "saving" | "saved" | "failed";
  failure?: SaveFailure;
  revision?: Revision;
  storageError?: boolean;
};

export type HandoffSnapshot = {
  userId: string;
  epoch: number;
  documentId: string;
  title: string;
  base: Revision;
  payload: SavePayload;
  draft: Draft | null;
  inFlight?: InFlightSave | null;
};

export type HandoffResult = { stored: true } | { stored: false; error: unknown };

export type TakenBackSave = {
  userId: string;
  documentId: string;
  title: string;
  payload: SavePayload;
  base: Revision;
  draft: Draft | null;
  inFlight: InFlightSave | null;
  state: "saving" | "saved" | "failed";
  failure?: SaveFailure;
};

export type SaveQueueDeps = {
  save: (input: {
    userId: string;
    documentId: string;
    payload: SavePayload;
    expectedUpdatedAt: Revision;
  }) => Promise<SaveAck>;
  read: (input: { userId: string; documentId: string }) => Promise<RemotePage>;
  storeDraft: (draft: Draft) => Promise<void>;
  removeDraft: (draft: Draft) => Promise<void>;
  classify: (error: unknown) => ClassifyResult;
};

type Flight = InFlightSave & { opId: number };

type Lane = {
  userId: string;
  documentId: string;
  epoch: number;
  title: string;
  base: Revision;
  latest: SavePayload;
  lastAcked: SavePayload | null;
  draft: Draft | null;
  opId: number;
  state: "saving" | "saved" | "failed";
  failure?: SaveFailure;
  revision?: Revision;
  storageError: boolean;
  owned: boolean;
  pumping: boolean;
  needsReconcile: boolean;
  ambiguous: SavePayload | null;
  inFlight: Flight | null;
};

function laneKey(userId: string, documentId: string) {
  return userId + "\0" + documentId;
}

function clonePayload(payload: SavePayload): SavePayload {
  return { ...payload, content: payload.content };
}

function cloneDraft(draft: Draft | null): Draft | null {
  return draft ? { ...draft, payload: clonePayload(draft.payload) } : null;
}

function payloadForDraft(lane: Lane): SavePayload {
  const payload = clonePayload(lane.latest);
  const draftTitle = lane.draft?.payload.title;
  if ((draftTitle ?? "").length > 500) payload.title = draftTitle;
  else if (lane.title.length > 500) payload.title = lane.title;
  return payload;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input).sort()) out[key] = sortKeys(input[key]);
  return out;
}

function canonicalJson(value: unknown): string | null {
  try {
    return JSON.stringify(sortKeys(value));
  } catch {
    return null;
  }
}

function serverBlockShape(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const block = item as Record<string, unknown>;
    const type = block.type;
    const children = serverBlockShape(block.children ?? []);
    const shaped: Record<string, unknown> = {
      id: block.id,
      type,
      props: block.props && typeof block.props === "object" && !Array.isArray(block.props) ? block.props : {},
      children:
        type === "columnList" || type === "column" || type === "toggleListItem"
          ? children
          : Array.isArray(children) && children.length
            ? children
            : [],
    };
    if (type === "table") shaped.content = block.content;
    else if (type !== "columnList" && type !== "column" && type !== "divider") {
      if (block.content !== undefined) shaped.content = block.content;
      else if (block.text !== undefined) shaped.text = block.text;
      else shaped.content = [];
    }
    return shaped;
  });
}

function sameCanonicalBlocks(left: unknown, right: unknown): boolean {
  const leftJson = canonicalJson(left);
  const rightJson = canonicalJson(right);
  if (leftJson && rightJson && leftJson === rightJson) return true;
  const leftShaped = canonicalJson(serverBlockShape(left));
  const rightShaped = canonicalJson(serverBlockShape(right));
  return Boolean(leftShaped && rightShaped && leftShaped === rightShaped);
}

function sameRemoteTitle(sent: string | undefined, remote: string): boolean {
  const title = sent ?? remote;
  return title === remote || title.trim() === remote || (title.trim() || "Untitled") === remote;
}

function matchesRemote(payload: SavePayload, remote: RemotePage): boolean {
  if (!sameRemoteTitle(payload.title, remote.title)) return false;
  return sameCanonicalBlocks(payload.content, remote.content);
}

function snapshotOf(lane: Lane): BackgroundSave {
  return {
    userId: lane.userId,
    epoch: lane.epoch,
    documentId: lane.documentId,
    title: lane.title,
    base: lane.base,
    payload: lane.latest,
    opId: lane.opId,
    state: lane.state,
    failure: lane.failure,
    revision: lane.revision,
    storageError: lane.storageError || undefined,
  };
}

export function createSaveQueue(deps: SaveQueueDeps) {
  let session: Session = { epoch: 0, userId: "" };
  const lanes = new Map<string, Lane>();
  const listeners = new Set<() => void>();
  let nextOpId = 1;

  function notify() {
    for (const listener of listeners) listener();
  }

  function visible(lane: Lane) {
    return lane.owned && lane.userId === session.userId && lane.epoch === session.epoch;
  }

  function currentLanes() {
    return [...lanes.values()].filter(visible);
  }

  async function persistDraft(lane: Lane) {
    if (!lane.draft) return;
    const draft = {
      ...lane.draft,
      user: lane.userId,
      base: lane.base,
      payload: payloadForDraft(lane),
    };
    lane.draft = draft;
    try {
      await deps.storeDraft(draft);
      lane.storageError = false;
    } catch {
      lane.storageError = true;
    }
  }

  async function clearDraftIfLatest(lane: Lane, acked: SavePayload) {
    if (!lane.owned || !lane.draft) return;
    if ((lane.draft.payload.title ?? "").length > 500 || lane.title.length > 500) return;
    if (!sameSaveBody(acked, lane.latest)) return;
    const draft = lane.draft;
    lane.draft = null;
    try {
      await deps.removeDraft(draft);
      lane.storageError = false;
    } catch {
      lane.draft = draft;
      lane.storageError = true;
    }
  }

  function fail(lane: Lane, failure: SaveFailure) {
    lane.inFlight = null;
    lane.state = "failed";
    lane.failure = failure;
    lane.needsReconcile = failure.kind === "network";
    notify();
  }

  async function applyAck(lane: Lane, flight: Flight, ack: SaveAck) {
    lane.inFlight = null;
    lane.base = ack.revision;
    lane.revision = ack.revision;
    lane.lastAcked = flight.payload;
    lane.needsReconcile = false;
    lane.failure = undefined;
    if (sameSaveBody(flight.payload, lane.latest)) {
      await clearDraftIfLatest(lane, flight.payload);
      if (sameSaveBody(flight.payload, lane.latest)) lane.state = "saved";
      else {
        lane.state = "saving";
        await persistDraft(lane);
      }
    } else {
      lane.state = "saving";
      await persistDraft(lane);
    }
    notify();
  }

  async function reconcile(lane: Lane, flight: Flight, error: unknown) {
    lane.ambiguous = clonePayload(flight.payload);
    try {
      const remote = await deps.read({ userId: lane.userId, documentId: lane.documentId });
      if (matchesRemote(flight.payload, remote)) {
        lane.ambiguous = null;
        await applyAck(lane, flight, { revision: remote.revision });
        return;
      }
      if (remote.revision !== flight.base) {
        fail(lane, { kind: "conflict", message: "This page changed elsewhere. Review your draft before continuing." });
        return;
      }
    } catch (readError) {
      const readClassified = deps.classify(readError);
      if (readClassified.kind !== "ambiguous") {
        fail(lane, readClassified);
        return;
      }
    }
    const classified = deps.classify(error);
    if (classified.kind === "ambiguous") {
      fail(lane, { kind: "network", message: classified.message });
      return;
    }
    fail(lane, classified);
  }

  async function settleFlight(lane: Lane, flight: Flight) {
    try {
      const ack = await flight.result;
      if (lane.inFlight !== flight) return;
      if (!lane.owned) {
        lane.inFlight = null;
        lane.base = ack.revision;
        lane.revision = ack.revision;
        lane.lastAcked = flight.payload;
        return;
      }
      await applyAck(lane, flight, ack);
    } catch (error) {
      if (lane.inFlight !== flight) return;
      if (!lane.owned) {
        lane.inFlight = null;
        return;
      }
      const classified = deps.classify(error);
      if (classified.kind === "ambiguous") {
        await reconcile(lane, flight, error);
        return;
      }
      fail(lane, classified);
    }
  }

  function startWrite(lane: Lane) {
    const payload = clonePayload(lane.latest);
    const base = lane.base;
    const opId = nextOpId++;
    const result = deps.save({
      userId: lane.userId,
      documentId: lane.documentId,
      payload,
      expectedUpdatedAt: base,
    });
    lane.inFlight = { opId, payload, base, result };
    lane.opId = opId;
    lane.state = "saving";
    lane.failure = undefined;
    notify();
  }

  async function pump(lane: Lane) {
    if (lane.pumping) return;
    lane.pumping = true;
    try {
      while (lane.owned) {
        if (lane.userId !== session.userId || lane.epoch !== session.epoch) break;
        if (lane.inFlight) {
          await settleFlight(lane, lane.inFlight);
          continue;
        }
        if (lane.state === "failed") break;
        if (lane.lastAcked && sameSaveBody(lane.lastAcked, lane.latest)) {
          lane.state = "saved";
          await clearDraftIfLatest(lane, lane.latest);
          notify();
          break;
        }
        if (lane.needsReconcile) {
          const probe: Flight = {
            opId: lane.opId,
            payload: clonePayload(lane.ambiguous ?? lane.latest),
            base: lane.base,
            result: Promise.resolve({ revision: lane.base }),
          };
          lane.needsReconcile = false;
          try {
            const remote = await deps.read({ userId: lane.userId, documentId: lane.documentId });
            if (matchesRemote(probe.payload, remote)) {
              await applyAck(lane, probe, { revision: remote.revision });
              continue;
            }
            if (remote.revision !== probe.base) {
              fail(lane, { kind: "conflict", message: "This page changed elsewhere. Review your draft before continuing." });
              break;
            }
          } catch (error) {
            const classified = deps.classify(error);
            fail(
              lane,
              classified.kind === "ambiguous"
                ? { kind: "network", message: classified.message }
                : classified,
            );
            break;
          }
        }
        if (!lane.owned) break;
        startWrite(lane);
      }
    } finally {
      lane.pumping = false;
      if (!lane.owned && !lane.inFlight) lanes.delete(laneKey(lane.userId, lane.documentId));
      notify();
    }
  }

  function adoptFlight(lane: Lane, inFlight: InFlightSave) {
    if (lane.inFlight) return;
    const opId = nextOpId++;
    lane.inFlight = {
      opId,
      payload: clonePayload(inFlight.payload),
      base: inFlight.base,
      result: inFlight.result,
    };
    lane.opId = opId;
    lane.base = inFlight.base;
  }

  return {
    setSession(next: Session) {
      session = next;
      notify();
    },

    async handoff(snapshot: HandoffSnapshot): Promise<HandoffResult> {
      const key = laneKey(snapshot.userId, snapshot.documentId);
      let lane = lanes.get(key);
      if (!lane) {
        lane = {
          userId: snapshot.userId,
          documentId: snapshot.documentId,
          epoch: snapshot.epoch,
          title: snapshot.title,
          base: snapshot.base,
          latest: clonePayload(snapshot.payload),
          lastAcked: null,
          draft: cloneDraft(snapshot.draft),
          opId: 0,
          state: "saving",
          storageError: false,
          owned: true,
          pumping: false,
          needsReconcile: false,
          ambiguous: null,
          inFlight: null,
        };
        lanes.set(key, lane);
      } else {
        lane.epoch = snapshot.epoch;
        lane.title = snapshot.title;
        lane.latest = clonePayload(snapshot.payload);
        lane.draft = cloneDraft(snapshot.draft) ?? lane.draft;
        lane.owned = true;
        lane.state = "saving";
        lane.failure = undefined;
        if (!lane.inFlight) {
          lane.base = snapshot.base;
          if (lane.revision) lane.lastAcked = null;
        }
      }
      if (snapshot.inFlight) adoptFlight(lane, snapshot.inFlight);

      let stored: HandoffResult = lane.draft
        ? { stored: true }
        : { stored: false, error: new Error("Draft missing") };
      if (lane.draft) {
        const draft = {
          ...lane.draft,
          user: snapshot.userId,
          payload: payloadForDraft(lane),
        };
        lane.draft = draft;
        try {
          await deps.storeDraft(draft);
          lane.storageError = false;
        } catch (error) {
          lane.storageError = true;
          stored = { stored: false, error };
        }
      }
      notify();
      void pump(lane);
      return stored;
    },

    async retry(userId: string, documentId: string) {
      const lane = lanes.get(laneKey(userId, documentId));
      if (!lane || !lane.owned || lane.state !== "failed") return;
      lane.state = "saving";
      lane.failure = undefined;
      notify();
      void pump(lane);
    },

    async discard(userId: string, documentId: string) {
      const lane = lanes.get(laneKey(userId, documentId));
      if (!lane) return;
      const draft = lane.draft;
      lane.draft = null;
      lane.owned = false;
      if (draft) {
        try {
          await deps.removeDraft(draft);
        } catch (error) {
          lane.storageError = true;
          notify();
          throw error;
        }
      }
      if (!lane.inFlight && !lane.pumping) lanes.delete(laneKey(userId, documentId));
      notify();
    },

    takeBack(userId: string, documentId: string): TakenBackSave | null {
      const lane = lanes.get(laneKey(userId, documentId));
      if (!lane || !lane.owned) return null;
      lane.owned = false;
      const taken: TakenBackSave = {
        userId: lane.userId,
        documentId: lane.documentId,
        title: lane.title,
        payload: clonePayload(lane.latest),
        base: lane.base,
        draft: cloneDraft(lane.draft),
        inFlight: lane.inFlight
          ? { payload: lane.inFlight.payload, base: lane.inFlight.base, result: lane.inFlight.result }
          : null,
        state: lane.state,
        failure: lane.failure,
      };
      if (!lane.inFlight && !lane.pumping) lanes.delete(laneKey(userId, documentId));
      notify();
      return taken;
    },

    list(): BackgroundSave[] {
      return currentLanes().map(snapshotOf);
    },

    pending(): BackgroundSave[] {
      return currentLanes().filter((lane) => lane.state === "saving").map(snapshotOf);
    },

    owns(userId: string, documentId: string) {
      const lane = lanes.get(laneKey(userId, documentId));
      return Boolean(lane?.owned && lane.userId === session.userId && lane.epoch === session.epoch);
    },

    failed(): BackgroundSave[] {
      return currentLanes().filter((lane) => lane.state === "failed").map(snapshotOf);
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type SaveQueue = ReturnType<typeof createSaveQueue>;
