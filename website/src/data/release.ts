import engine from "../../../packages/engine/package.json" with { type: "json" };
export const engineVersion = engine.version;

// The download stays pinned even when package.json moves on to the next candidate.
export const version = "5.0.0-rc.1";
export const archive = `/releases/reservation-engine-${version}.tgz`;
