import { makePromise, makeSetterWithPatches, Signal, SimpleLogger } from "@lmstudio/lms-common";
import { BackendInterface } from "@lmstudio/lms-communication";
import { type Context, type ContextCreator } from "@lmstudio/lms-communication-server";
import { z } from "zod";
import { createControllableMockedPorts } from "./createControllableMockedPorts.js";
import { createMockedPorts } from "./createMockedPorts.js";

interface Draft {
  text: string;
}

const createContext: ContextCreator<Context> = params => ({
  logger: new SimpleLogger(`Test:${params.endpointName}`),
});

function createDraftBackend() {
  return new BackendInterface().addWritableSignalEndpoint("draft", {
    creationParameter: z.object({}),
    signalData: z.object({ text: z.string() }),
  });
}

describe("Writable signal relay", () => {
  /** A server that forwards writes to another server must not strand the client. */
  it("settles writes the next hop loses, then saves new writes", async () => {
    const [hostSignal, setHostSignal] = Signal.create<Draft>({ text: "" });
    // The host keeps the first write without applying or acknowledging it.
    const heldWrite = makePromise<void>();
    let holdNextWrite = true;
    const hostSetter = makeSetterWithPatches<Draft>((updater, tags) => {
      if (holdNextWrite) {
        holdNextWrite = false;
        heldWrite.resolve();
        return;
      }
      setHostSignal.withPatchUpdater(updater, tags);
    });
    const hostBackend = createDraftBackend();
    hostBackend.handleWritableSignalEndpoint("draft", () => [hostSignal, hostSetter] as const);
    const link = createControllableMockedPorts(hostBackend, createContext);

    const relayBackend = createDraftBackend();
    relayBackend.handleWritableSignalEndpoint("draft", () => {
      const [signal, setter] = link.clientPort.createWritableSignal("draft", {});
      return [signal.getPessimisticSignal(), setter] as const;
    });
    const { clientPort } = createMockedPorts(relayBackend, createContext);
    const [draftSignal, setDraft] = clientPort.createWritableSignal("draft", {});
    const unsubscribe = draftSignal.subscribe(() => {});
    try {
      await draftSignal.pull();

      // The relay forwarded this write and is waiting for the host when the link drops.
      setDraft({ text: "in flight" });
      await heldWrite.promise;
      link.simulateDisconnect();
      await draftSignal.waitForWritesSettled({ timeoutMs: 1_000 });

      // The relay's source has an error, so this write is dropped as soon as it arrives.
      setDraft({ text: "after the drop" });
      await draftSignal.waitForWritesSettled({ timeoutMs: 1_000 });
      expect(hostSignal.get()).toEqual({ text: "" });

      link.simulateReconnect();
      await new Promise(resolve => setTimeout(resolve, 0));
      setDraft({ text: "after reconnecting" });
      await draftSignal.waitForWritesSettled({ timeoutMs: 1_000 });
      expect(hostSignal.get()).toEqual({ text: "after reconnecting" });
    } finally {
      unsubscribe();
    }
  });
});
