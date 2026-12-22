import { randomBytes, createHash } from "node:crypto";

// The capability belongs only to this transport. Never pass it to a browser process.
export const capability = process.env.DJY_CAPABILITY || randomBytes(32).toString("hex");
delete process.env.DJY_CAPABILITY;
export const owner = createHash("sha256").update(capability).digest("hex");
