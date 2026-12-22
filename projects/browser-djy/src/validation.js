import { z } from "zod/v4";

export function validateViewport(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || height < 240 ||
      width > 3840 || height > 3840 || width * height > 8_294_400) throw Error("invalid_viewport");
  return { width, height };
}

const pixel = z.int().min(0).max(20_000);
const point = { x: pixel, y: pixel };
const at = (name, fields = {}) => z.strictObject({ action: z.literal(name), ...point, ...fields });
export const actionSchema = z.discriminatedUnion("action", [
  at("move"), at("click"), at("double_click"), at("right_click"),
  at("drag", { endX: pixel, endY: pixel }),
  at("wheel", { delta: z.int().min(-1200).max(1200).refine(value => value !== 0) }),
  at("long_press", { durationMs: z.int().min(500).max(10000).default(800) }),
  at("short_press", { durationMs: z.int().min(1).max(499).default(80) }),
  z.strictObject({ action: z.literal("undo") }),
  z.strictObject({ action: z.literal("redo") }),
  z.strictObject({ action: z.literal("type"), text: z.string().min(1).max(16384) }),
  z.strictObject({ action: z.literal("wait"), durationMs: z.int().min(1).max(30000) }),
  z.strictObject({ action: z.literal("set_visibility"), visible: z.boolean() }),
]);

export const sequenceFields = {
  steps:z.array(actionSchema).min(1).max(12),
  captureAfter:z.boolean().optional(), hidePointer:z.boolean().optional(), allowWheel:z.boolean().optional(),
};
export const sequenceValid = plan =>
  (!plan.hidePointer || plan.captureAfter === true) &&
  plan.steps.every(s => s.action !== "wheel" || (plan.allowWheel && Math.abs(s.delta)<=120)) &&
  plan.steps.reduce((n,s)=>n+(s.durationMs??0),0)<=5000 &&
  new TextEncoder().encode(JSON.stringify(plan.steps)).length<=6000;
export const embeddedPlan = z.strictObject(sequenceFields).refine(sequenceValid);

export function validatePointerAction(input) {
  const result = actionSchema.safeParse(input);
  if (!result.success) throw Error("invalid_pointer_action");
  return result.data;
}
