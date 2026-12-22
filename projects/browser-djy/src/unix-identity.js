import { readFileSync, writeFileSync, lstatSync, linkSync, unlinkSync } from "node:fs";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { privateDir } from "./unix.js";

process.umask(0o077);
// Unix identity, logs and slot state share ~/.djy and the DJY_* environment namespace.
const state = privateDir(join(homedir(), ".djy"));
process.env.DJY_LOG_DIR ||= join(state, "logs");
process.env.DJY_BROWSER_RUNTIME ||= join(state, "slots");

// Publish the complete secret atomically even when two CLI processes start together.
export function secret(file) {
  const temp = join(dirname(file), ".djy-" + randomUUID());
  if (!lstatSync(file, { throwIfNoEntry: false })) {
    writeFileSync(temp, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
    try { linkSync(temp, file); }
    catch (e) { if (e.code !== "EEXIST") throw e; }
    finally { unlinkSync(temp); }
  }
  const st = lstatSync(file);
  if (!st.isFile() || st.uid !== process.getuid() || st.mode & 0o077 || st.size !== 64)
    throw Error("invalid_private_file");
  const key = readFileSync(file, "utf8");
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("invalid_private_file");
  return key;
}

export function setIdentity(session) {
  process.env.DJY_CAPABILITY = createHmac("sha256", secret(join(state,"user.key")))
    .update(session).digest("hex");
}
