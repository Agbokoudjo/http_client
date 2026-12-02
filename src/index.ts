//src/index.ts
export type * from "./types";
export { RequestType, EventTargetType } from "./types";   // ← AJOUTER
export type * from "./contracts";
export * from "./events";
export * from "./utils";
export * from "./cache";
export * from "./core";
export * from "./retry";

export type { BadResponseHttpContext,HttpRedirectResponseErrorContext } from "./exceptions";
export { BadResponseHttp,HttpRedirectResponseError } from "./exceptions";