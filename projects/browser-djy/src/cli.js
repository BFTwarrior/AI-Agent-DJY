import { createInterface } from "node:readline";
import { execute, errorCode } from "./browser.js";
import { logEvent } from "./log.js";

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (!line.trim()) continue;
  try {
    const { command, ...args } = JSON.parse(line);
    const name = command.startsWith("browser_") ? command : "browser_" + command;
    await logEvent("command_start", { command: name, action: args.input?.action, connectionId: args.connectionId });
    const result = await execute(name, args);
    console.log(JSON.stringify({ ok: true, result }));
    await logEvent("command_ok", { command: name, connectionId: result.connectionId, reused: result.reused });
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: error instanceof SyntaxError ? "invalid_json" : errorCode(error) }));
    await logEvent("command_error", { error: error instanceof SyntaxError ? "invalid_json" : errorCode(error) });
    process.exitCode = 1;
  }
}
