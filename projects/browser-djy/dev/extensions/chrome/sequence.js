// One ordered run. Never retry a dispatched input, even if its acknowledgement is lost.
export async function sequence(plan, check, act, capture, clock = () => performance.now()) {
  const start = clock();
  let completed = 0, pointer, phase = "check";
  const elapsed = () => Math.round(clock()-start);
  const guard = async () => {
    phase = "check";
    if (elapsed() > 15000) throw Error("sequence_deadline");
    await check();
  };
  try {
    for (const input of plan.steps) {
      await guard();
      phase = "input";
      const result = await act(input);
      completed++;
      pointer = result.pointer;
    }
    let shot = {};
    if (plan.captureAfter) {
      await guard();
      phase = "capture";
      shot = await capture();
    }
    // The deadline gates new work. Keep a completed frame after checking the target.
    phase = "check";
    await check();
    return {status:"complete", completed, elapsedMs:elapsed(), pointer, ...shot};
  } catch (error) {
    return {status:"stopped", completed, phase, elapsedMs:elapsed(), uncertain:phase==="input" && !["outside_viewport","invalid_duration","bad_point"].includes(error.message),
      reason:/^[a-z_]{2,64}$/.test(error.message) ? error.message : "step_failed"};
  }
}
