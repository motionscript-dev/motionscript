import { V1_REMOVED } from "@motionscript/core";

/**
 * `@motionscript/sdk/v1`: the v1 component API, for components written for engine 1. 2D and audio are as they were; 3D
 * starts again at `/v2`, and a 3D name or value that is gone stops with what to write instead.
 */
export * from "@motionscript/core/sdk";
export const evaluateRoundedBox = V1_REMOVED.evaluateRoundedBox;
export const segmentsOf = V1_REMOVED.segmentsOf;
