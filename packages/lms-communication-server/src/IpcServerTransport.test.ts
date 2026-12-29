import { EventEmitter } from "events";
import { IpcServerTransport } from "./IpcServerTransport.js";
import { type MessagePortMain } from "./electronTypes.js";

describe("IpcServerTransport", () => {
  test("does not log the contents of a message that fails to parse", () => {
    const port = Object.assign(new EventEmitter(), { start: () => {}, postMessage: () => {} });
    const logged: Array<unknown> = [];
    const log = (...args: Array<unknown>) => void logged.push(...args);
    const received = jest.fn();
    new IpcServerTransport(
      port as unknown as MessagePortMain,
      received,
      () => {},
      () => {},
      { info: log, warn: log, error: log, debug: log },
    );
    port.emit("message", {
      data: { type: "rpcCall", endpoint: 1, parameter: { value: "message-contents" } },
    });
    expect(received).not.toHaveBeenCalled();
    expect(logged.length).toBeGreaterThan(0);
    expect(JSON.stringify(logged)).not.toContain("message-contents");
  });
});
