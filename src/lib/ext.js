// OpenPrintHQ browser extension -- the one namespace both engines answer to.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Firefox defines `browser` with promise-returning methods. Chrome defines
// `chrome`, which has returned promises for MV3 since 116 but has no `browser`
// at all. Firefox also exposes `chrome`, for compatibility, and whether every
// method on it resolves as a promise is not a thing worth betting a capture on.
//
// So: prefer `browser` where it exists. Every call in this extension is awaited,
// and this is the shim that makes that true on both.
export const ext = globalThis.browser ?? globalThis.chrome;
