import { allowed } from "./policy.js";
import { z } from "zod/v4";
import { actionSchema, sequenceFields, sequenceValid } from "./validation.js";
import { linkSchemas } from "./link.js";
import { browserNames } from "./config.js";

export const publicActions = actionSchema.options.map(option => option.shape.action.value);
const slot = { browser: z.enum(browserNames), slot: z.int().min(0).max(31) };
const session = { ...slot, sessionId: z.uuid() };
const page = { ...session, targetId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) };
const url = z.url().refine(allowed);
const timing = z.strictObject({
  enabled: z.boolean().optional(), seed: z.string().max(80).optional(),
  moveMinMs: z.int().min(0).max(2000).optional(), moveMaxMs: z.int().min(0).max(5000).optional(),
  clickHoldMs: z.int().min(0).max(2000).optional(), jitterPx: z.int().min(0).max(8).optional(),
});
export const schemas = {
  browser_start: z.strictObject({ ...slot, url: url.optional() }),
  browser_status: z.strictObject(slot),
  browser_list_pages: z.strictObject(session),
  browser_open_page: z.strictObject({ ...session, url }),
  browser_sequence: z.strictObject({ ...page, ...sequenceFields }).refine(sequenceValid),
  browser_pointer_action: z.strictObject({ ...page, input: actionSchema, timing: timing.optional() }),
  browser_capture: z.strictObject({ ...page, hidePointer: z.boolean().optional() }),
  browser_stop: z.strictObject(session),
  ...linkSchemas,
};
export const publicToolNames = Object.keys(schemas);

export function pointerIdForTarget(slot, targetId) {
  const clean = value => String(value).replace(/[^a-zA-Z0-9_-]/g, "_");
  return "djy-pointer-" + clean(slot) + "-" + clean(targetId);
}
