import type { Patch } from "@lmstudio/immer-with-plugins";
import {
  OWLSignal,
  type Setter,
  type StripNotAvailable,
  type SubscribeUpstream,
  type WriteTag,
} from ".";

/**
 * Creates a mock upstream for testing OWLSignal.
 * Captures subscribeUpstream and writeUpstream calls and provides helpers to simulate updates/errors.
 */
function createMockUpstream<TData>() {
  let setDownstream: Setter<TData> | null = null;
  let errorListener: ((error: any) => void) | null = null;
  let subscriptionCount = 0;

  const subscribeUpstream: SubscribeUpstream<TData> = (setter, onError) => {
    setDownstream = setter;
    errorListener = onError;
    subscriptionCount++;
    return () => {
      setDownstream = null;
      errorListener = null;
      subscriptionCount--;
    };
  };

  const writes: Array<{ data: TData; patches: Patch[]; tags: WriteTag[] }> = [];
  const writeUpstream = (data: TData, patches: Patch[], tags: WriteTag[]) => {
    writes.push({ data, patches, tags });
    return true; // Sent successfully
  };

  return {
    subscribeUpstream,
    writeUpstream,
    // Test helpers
    simulateUpdate: (
      value: StripNotAvailable<TData>,
      patches: Patch[] = [],
      tags: WriteTag[] = [],
    ) => {
      if (setDownstream === null) {
        throw new Error("Not subscribed");
      }
      setDownstream.withValueAndPatches(value, patches, tags);
    },
    simulateError: (error: any) => {
      if (errorListener === null) {
        throw new Error("Not subscribed");
      }
      errorListener(error);
    },
    getWrites: () => writes,
    getLastWrite: () => writes[writes.length - 1],
    getSubscriptionCount: () => subscriptionCount,
    isSubscribed: () => setDownstream !== null,
  };
}

describe("OWLSignal Write Loop Error Recovery", () => {
  describe("Baseline Write Functionality", () => {
    /** A forwarding subscriber needs confirmed patches even while the UI has a pending edit. */
    it("exposes confirmed patches without publishing optimistic updates", async () => {
      const initial = { changed: { count: 0 }, untouched: { label: "Keep" } };
      const mock = createMockUpstream<typeof initial>();
      const [signal, setter] = OWLSignal.create(
        initial,
        mock.subscribeUpstream,
        mock.writeUpstream,
      );
      const confirmed = signal.getPessimisticSignal();
      const received = jest.fn();
      const unsubscribe = confirmed.subscribeFull(received);
      try {
        mock.simulateUpdate(initial);
        received.mockClear();
        setter.withProducer(
          value => {
            value.changed.count = 1;
          },
          ["edit"],
        );
        expect(signal.get().changed.count).toBe(1);
        expect(confirmed.get()).toBe(initial);
        expect(received).not.toHaveBeenCalled();

        const write = mock.getLastWrite();
        mock.simulateUpdate(write.data, write.patches, write.tags);
        expect(confirmed.get()).toBe(write.data);
        expect(confirmed.get().untouched).toBe(initial.untouched);
        expect(received).toHaveBeenLastCalledWith(
          write.data,
          [{ op: "replace", path: ["changed", "count"], value: 1 }],
          write.tags,
        );

        received.mockClear();
        mock.simulateUpdate(write.data, [], ["no-change"]);
        expect(received).toHaveBeenLastCalledWith(write.data, [], ["no-change"]);
      } finally {
        unsubscribe();
      }
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mock.getSubscriptionCount()).toBe(0);
    });

    it("should complete write successfully when upstream confirms", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      // Subscribe to activate the signal
      signal.subscribe(() => {});

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value from upstream (signal starts stale)
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Initial value should be available
      expect(signal.get()).toEqual({ count: 0 });

      // Perform a write - returns void, not a promise
      setter({ count: 1 });

      // Should immediately update optimistically
      expect(signal.get()).toEqual({ count: 1 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Verify writeUpstream was called
      expect(mock.getWrites().length).toBe(1);
      const write = mock.getLastWrite();
      expect(write.data).toEqual({ count: 1 });

      // Simulate upstream confirmation with matching tag
      mock.simulateUpdate({ count: 1 }, [], write.tags);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Value should still be correct
      expect(signal.get()).toEqual({ count: 1 });
    });

    it("should settle once when writeUpstream confirms synchronously and returns false", async () => {
      const initialValue = { count: 0 };
      let emitUpstream!: Setter<typeof initialValue>;
      let writeCount = 0;
      const [signal, setter] = OWLSignal.create(
        initialValue,
        setDownstream => {
          emitUpstream = setDownstream;
          return () => {};
        },
        (data, patches, tags) => {
          writeCount++;
          emitUpstream.withValueAndPatches(data, patches, tags);
          return false;
        },
      );
      signal.subscribe(() => {});
      emitUpstream(initialValue);

      setter.withProducer(draft => {
        draft.count = 1;
      });
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(writeCount).toBe(1);
      expect(signal.get()).toEqual({ count: 1 });
      expect(signal.isStale()).toBe(false);
    });

    it("should start one write loop when subscribing produces a synchronous value", async () => {
      const initialValue = { count: 0 };
      let writeCount = 0;
      const [signal, setter] = OWLSignal.create(
        initialValue,
        setDownstream => {
          setDownstream(initialValue);
          return () => {};
        },
        () => {
          writeCount++;
          return false;
        },
      );

      setter.withProducer(draft => {
        draft.count = 1;
      });
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(writeCount).toBe(1);
      expect(signal.isStale()).toBe(true);
    });

    it("should forward stale inner tags without restoring outer freshness", () => {
      const initialValue = { count: 0 };
      let emitUpstream!: Setter<typeof initialValue>;
      let markUpstreamStale!: (tags?: Array<WriteTag>) => void;
      const [signal] = OWLSignal.create(
        initialValue,
        (setDownstream, _errorListener, markDownstreamStale) => {
          emitUpstream = setDownstream;
          markUpstreamStale = markDownstreamStale;
          return () => {};
        },
        () => true,
      );
      const callbackFull = jest.fn();
      signal.subscribeFull(callbackFull);
      emitUpstream(initialValue);
      callbackFull.mockClear();

      markUpstreamStale(["stale-tag"]);

      expect(signal.isStale()).toBe(true);
      expect(signal.get()).toEqual(initialValue);
      expect(callbackFull).toHaveBeenCalledWith(initialValue, [], ["stale-tag"]);
    });

    it("should batch multiple rapid writes", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      signal.subscribe(() => {});
      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);
      await new Promise(resolve => setTimeout(resolve, 0));

      // Three rapid writes - no promises returned
      setter({ count: 1 });
      setter({ count: 2 });
      setter({ count: 3 });

      // Optimistic value should be the latest
      expect(signal.get()).toEqual({ count: 3 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Should batch into a single write upstream
      expect(mock.getWrites().length).toBeGreaterThanOrEqual(1);
      const write = mock.getLastWrite();

      // The write should include the final value
      expect(write.data.count).toBeGreaterThanOrEqual(1);

      // Confirm the write with the final value
      mock.simulateUpdate({ count: 3 }, [], write.tags);

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.get()).toEqual({ count: 3 });
    });
  });

  describe("Transport Error During Write", () => {
    it("should handle transport error during in-flight write and allow recovery", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      signal.subscribe(() => {});
      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);
      await new Promise(resolve => setTimeout(resolve, 0));

      // Start a write - no promise returned
      setter({ count: 1 });

      // Optimistic value should update immediately
      expect(signal.get()).toEqual({ count: 1 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Verify write was sent
      expect(mock.getWrites().length).toBe(1);

      // Simulate transport error BEFORE confirmation
      mock.simulateError(new Error("Transport disconnected"));

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);

      // Recover from error
      const recovered = signal.recoverFromError();
      expect(recovered).toBe(true);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should no longer be in error state
      expect(signal.hasError()).toBe(false);

      // Provide a fresh value after recovery
      mock.simulateUpdate({ count: 1 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // NOW THE KEY TEST: Can we write again after recovery?
      setter({ count: 2 });

      // Optimistic value should update
      expect(signal.get()).toEqual({ count: 2 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Verify second write was sent (proves write loop recovered)
      expect(mock.getWrites().length).toBe(2);
      const secondWrite = mock.getLastWrite();
      expect(secondWrite.data).toEqual({ count: 2 });

      // Confirm the second write
      mock.simulateUpdate({ count: 2 }, [], secondWrite.tags);

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.get()).toEqual({ count: 2 });
    });

    it("should fail all queued writes on transport error", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      signal.subscribe(() => {});
      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);
      await new Promise(resolve => setTimeout(resolve, 0));

      // Queue three writes - no promises returned
      setter({ count: 1 });
      setter({ count: 2 });
      setter({ count: 3 });

      // Optimistic value should be latest
      expect(signal.get()).toEqual({ count: 3 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // At least one write should be sent
      expect(mock.getWrites().length).toBeGreaterThanOrEqual(1);

      // Simulate transport error before confirmation
      mock.simulateError(new Error("Transport disconnected"));

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);

      // Recover
      signal.recoverFromError();

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide fresh value
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // The writes queued behind the failed one are not replayed after recovery.
      expect(mock.getWrites()).toHaveLength(1);
      expect(signal.get()).toEqual({ count: 0 });

      // New write should work
      setter({ count: 4 });

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(mock.getWrites()).toHaveLength(2);
      const write = mock.getLastWrite();
      mock.simulateUpdate({ count: 4 }, [], write.tags);

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.get()).toEqual({ count: 4 });
    });

    it("should roll back a failed write while the inner signal remains fresh", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter, emitWriteError] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );
      const callbackFull = jest.fn();
      signal.subscribeFull(callbackFull);

      mock.simulateUpdate({ count: 0 });
      callbackFull.mockClear();

      setter({ count: 1 }, ["failed-write"]);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(signal.get()).toEqual({ count: 1 });

      emitWriteError(mock.getLastWrite().tags, new Error("write rejected"));
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.isStale()).toBe(false);
      expect(signal.get()).toEqual({ count: 0 });
      expect(callbackFull).toHaveBeenLastCalledWith(
        { count: 0 },
        [{ op: "replace", path: [], value: { count: 0 } }],
        ["failed-write"],
      );
    });

    it("should flush pending write tags to full subscribers on transport error", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 5 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      const seenTags: WriteTag[] = [];
      signal.subscribeFull((_value, _patches, tags) => {
        if (tags.length > 0) {
          seenTags.push(...tags);
        }
      });

      signal.subscribe(() => {});
      await new Promise(resolve => setTimeout(resolve, 0));

      mock.simulateUpdate({ count: 5 }, []);
      await new Promise(resolve => setTimeout(resolve, 0));

      const tag = "pending-write-tag";
      setter({ count: 10 }, [tag]);

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(seenTags).not.toContain(tag);
      expect(mock.getWrites().length).toBeGreaterThanOrEqual(1);

      mock.simulateError(new Error("Transport disconnected"));
      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.hasError()).toBe(true);
      expect(seenTags).toContain(tag);
    });
  });

  describe("Error During Write Loop Pull", () => {
    it("should handle error during initial pull in write loop", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      // Don't subscribe yet - signal is stale
      // Write loop will need to pull first

      // Attempt to write while stale
      setter({ count: 1 });

      // Optimistic value updates immediately
      expect(signal.get()).toEqual({ count: 1 });

      // The write loop will subscribe and try to pull
      await new Promise(resolve => setTimeout(resolve, 0));

      // Simulate error during pull
      mock.simulateError(new Error("Error during pull"));

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);

      // Recover
      signal.recoverFromError();

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // The write that was waiting for fresh data is not replayed after recovery.
      expect(mock.getWrites()).toHaveLength(0);
      expect(signal.get()).toEqual({ count: 0 });

      // New write should work. Nothing else subscribes, so the write loop pulls a fresh value again.
      setter({ count: 2 });

      await new Promise(resolve => setTimeout(resolve, 0));
      mock.simulateUpdate({ count: 0 }, []);
      await new Promise(resolve => setTimeout(resolve, 0));

      const write = mock.getLastWrite();
      expect(write.data).toEqual({ count: 2 });
      mock.simulateUpdate({ count: 2 }, [], write.tags);

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.get()).toEqual({ count: 2 });
    });
  });

  describe("Passive Subscription After Error", () => {
    it("should reset isSubscriptionHandledByWriteLoop flag on error", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      const receivedValues: Array<{ count: number }> = [];
      signal.subscribe(value => {
        receivedValues.push(value);
      });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Should have received initial value
      expect(receivedValues).toContainEqual({ count: 0 });

      // Start a write (sets isSubscriptionHandledByWriteLoop = true)
      setter({ count: 1 });

      // Optimistic value updates immediately
      expect(signal.get()).toEqual({ count: 1 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Simulate transport error
      mock.simulateError(new Error("Transport error"));

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);

      // Recover
      signal.recoverFromError();

      await new Promise(resolve => setTimeout(resolve, 0));

      // Now send an update that's NOT from a write (no matching tag)
      // This tests that passive subscription works again
      mock.simulateUpdate({ count: 5 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should receive the update (proves passive subscription works)
      expect(receivedValues).toContainEqual({ count: 5 });
      expect(signal.get()).toEqual({ count: 5 });
    });

    it("should receive updates after recovery without new writes", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      const receivedValues: Array<{ count: number }> = [];
      signal.subscribe(value => {
        receivedValues.push(value);
      });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Start write
      setter({ count: 1 });

      // Optimistic value updates immediately
      expect(signal.get()).toEqual({ count: 1 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Error before confirmation
      mock.simulateError(new Error("Transport error"));

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);

      // Recover
      signal.recoverFromError();

      await new Promise(resolve => setTimeout(resolve, 0));

      // Send update from upstream (not a write)
      mock.simulateUpdate({ count: 99 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Should receive the update
      expect(receivedValues).toContainEqual({ count: 99 });
      expect(signal.get()).toEqual({ count: 99 });
    });
  });

  describe("Optimistic Value Handling", () => {
    it("should handle optimistic value correctly during error", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      signal.subscribe(() => {});

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Write with optimistic update
      setter({ count: 1 });

      // Should immediately see optimistic value
      expect(signal.get()).toEqual({ count: 1 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Simulate error
      mock.simulateError(new Error("Transport error"));

      await new Promise(resolve => setTimeout(resolve, 0));

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);
      expect(signal.get()).toEqual({ count: 1 });

      signal.recoverFromError();

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide fresh value after recovery
      mock.simulateUpdate({ count: 1 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Should be able to write again
      setter({ count: 2 });

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.get()).toEqual({ count: 2 });

      const write = mock.getLastWrite();
      mock.simulateUpdate({ count: 2 }, [], write.tags);

      await new Promise(resolve => setTimeout(resolve, 0));

      expect(signal.get()).toEqual({ count: 2 });
    });
  });

  describe("Error Signal Behavior", () => {
    it("should emit error on errorSignal when transport error occurs", async () => {
      const mock = createMockUpstream<{ count: number }>();
      const [signal, setter] = OWLSignal.create(
        { count: 0 },
        mock.subscribeUpstream,
        mock.writeUpstream,
      );

      signal.subscribe(() => {});

      await new Promise(resolve => setTimeout(resolve, 0));

      // Provide initial value
      mock.simulateUpdate({ count: 0 }, []);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Subscribe to error signal and capture errors
      const errors: Array<Error | null> = [];
      signal.errorSignal.subscribe(error => {
        errors.push(error);
      });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Should start with null (no error) - check using get() instead of subscription array
      expect(signal.errorSignal.get()).toBe(null);

      // Start write
      setter({ count: 1 });

      await new Promise(resolve => setTimeout(resolve, 0));

      // Simulate error
      const testError = new Error("Transport error");
      mock.simulateError(testError);

      await new Promise(resolve => setTimeout(resolve, 0));

      // Error signal should emit the error
      expect(errors.some(e => e !== null && e.message === "Transport error")).toBe(true);

      // Signal should be in error state
      expect(signal.hasError()).toBe(true);
    });
  });
});

describe("OWLSignal waitForWritesSettled", () => {
  /** Creates a subscribed signal holding "hello" whose writes the test acknowledges one at a time. */
  async function createSignal() {
    const mock = createMockUpstream<string>();
    const [signal, setter, emitWriteError] = OWLSignal.create(
      "",
      mock.subscribeUpstream,
      mock.writeUpstream,
    );
    const unsubscribe = signal.subscribe(() => {});
    await new Promise(resolve => setTimeout(resolve, 0));
    mock.simulateUpdate("hello");
    const acknowledgeLastWrite = async () => {
      const write = mock.getLastWrite()!;
      mock.simulateUpdate(write.data, write.patches, write.tags);
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    return { mock, signal, setter, emitWriteError, unsubscribe, acknowledgeLastWrite };
  }

  it("waits for every write made before the call, even when the value is back where it started", async () => {
    const { signal, setter, unsubscribe, acknowledgeLastWrite } = await createSignal();
    await expect(signal.waitForWritesSettled()).resolves.toBeUndefined();

    // Type a character and delete it before the first write is saved.
    setter("hello!");
    setter("hello");
    expect(signal.get()).toBe(signal.getPessimistic());
    let isSettled = false;
    const waiting = signal.waitForWritesSettled().then(() => {
      isSettled = true;
    });
    // Writes made after the call are not waited for.
    setter("hello again");

    await acknowledgeLastWrite();
    expect(isSettled).toBe(false);
    await acknowledgeLastWrite();
    await waiting;
    expect(signal.getPessimistic()).toBe("hello again");
    unsubscribe();
  });

  it("covers the write that notified the subscriber starting the wait", async () => {
    const { signal, setter, unsubscribe, acknowledgeLastWrite } = await createSignal();
    let isSettled = false;
    let waiting: Promise<void> | null = null;
    const unsubscribeWaiter = signal.subscribe(() => {
      waiting = signal.waitForWritesSettled().then(() => {
        isSettled = true;
      });
    });
    setter("hello!");
    unsubscribeWaiter();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(isSettled).toBe(false);
    await acknowledgeLastWrite();
    await waiting;
    expect(isSettled).toBe(true);
    unsubscribe();
  });

  it("resolves when a write is dropped", async () => {
    const { mock, signal, setter, emitWriteError, unsubscribe } = await createSignal();
    setter("hello!");
    const waiting = signal.waitForWritesSettled();
    emitWriteError(mock.getLastWrite()!.tags, new Error("Write failed"));
    await expect(waiting).resolves.toBeUndefined();
    unsubscribe();
  });

  it("rejects on a signal error or a timeout", async () => {
    const { mock, signal, setter, unsubscribe } = await createSignal();
    setter("hello!");
    await expect(signal.waitForWritesSettled({ timeoutMs: 10 })).rejects.toThrow("within 10ms");
    const waiting = signal.waitForWritesSettled();
    mock.simulateError(new Error("Transport error"));
    await expect(waiting).rejects.toThrow("Transport error");
    unsubscribe();
  });
});
