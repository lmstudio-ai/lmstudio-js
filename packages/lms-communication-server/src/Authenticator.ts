import { type BufferedEvent, type LoggerInterface } from "@lmstudio/lms-common";
import { type AuthPacket, type ParallelDataStreams } from "@lmstudio/lms-communication";
import { type ClientHolder } from "./AuthenticatedWsServer.js";

export interface ContextCreatorParams {
  type: "rpc" | "channel" | "signal" | "writableSignal";
  endpointName: string;
  /** The port's parallel data streams, for contexts that let handlers use them. */
  pds: ParallelDataStreams;
  /**
   * Only set for signals and writable signals. Ends the subscription with `error`, the same way as
   * when the handler throws. Does nothing after the subscription has ended.
   */
  failSubscription?: (error: unknown) => void;
}

export interface Context {
  logger: LoggerInterface;
}

export type ContextCreator<TContext extends Context> = (params: ContextCreatorParams) => TContext;

export abstract class Authenticator<TContext extends Context> {
  public abstract authenticate(authPacket: AuthPacket): Promise<{
    holder: ClientHolder;
    contextCreator: ContextCreator<TContext>;
    authenticationRevokedEvent: BufferedEvent<void>;
  }>;
}
