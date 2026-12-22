using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal static class NativeHost {
    static readonly Stream input = Console.OpenStandardInput();
    static readonly Stream output = Console.OpenStandardOutput();
    static readonly object gate = new object();
    static NamedPipeServerStream pending;
    static string jobId;
    static Timer deadline;
    static bool acquiring;
    static string preparedReply;
    static string previousOwner;
    static long previousExpires;

    static void Rollback() {
        owner = previousOwner;
        expires = previousExpires;
    }

    static int DeadlineMs(Map job) {
        if (Flag(job, "acquire")) return 5000;
        object raw, action, duration;
        if (job.TryGetValue("input", out raw)) {
            var inputJob = raw as Map;
            if (inputJob != null && inputJob.TryGetValue("action", out action) &&
                (action as string) == "wait" && inputJob.TryGetValue("durationMs", out duration) &&
                duration is int && (int)duration > 0 && (int)duration <= 30000)
                return (int)duration + 4000;
        }
        return 44000;
    }

    // The previous deadline may already be queued when the next job starts.
    static void Expire(object id) {
        NamedPipeServerStream pipe;
        lock (gate) {
            if (pending == null || jobId != (string)id) return;
            // An unacknowledged commit may have reached storage. Fail closed until reconnect.
            if (acquiring && preparedReply == null) Rollback();
            pipe = pending;
            pending = null;
            deadline.Dispose();
        }
        try { Reply(pipe, "{\"error\":\"link_timeout\"}"); }
        catch (IOException) { }
    }

    static string metadata;
    static string pipeName;
    static PipeSecurity security;

    static byte[] ReadBytes(int count) {
        var data = new byte[count];
        for (int offset = 0; offset < count;) {
            int read = input.Read(data, offset, count - offset);
            if (read == 0) throw new EndOfStreamException();
            offset += read;
        }
        return data;
    }

    static string ReadMessage() {
        int length = BitConverter.ToInt32(ReadBytes(4), 0);
        if (length <= 0 || length > 64000000) throw new InvalidDataException();
        return Encoding.UTF8.GetString(ReadBytes(length));
    }

    static void Send(object message) {
        var data = Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(message));
        output.Write(BitConverter.GetBytes(data.Length), 0, 4);
        output.Write(data, 0, data.Length);
        output.Flush();
    }

    static void Reply(NamedPipeServerStream pipe, string json) {
        using (pipe) {
            byte[] bytes = Encoding.UTF8.GetBytes(json + "\n");
            pipe.Write(bytes, 0, bytes.Length);
            pipe.WaitForPipeDrain();
        }
    }

    static bool launcher;
    static string owner;
    static long expires;
    static bool releasing;
    const int LeaseMinutes = 15;

    // Compare credential hashes and remove the raw credential before forwarding a job.
    static string Fingerprint(Map job) {
        object value;
        if (!job.TryGetValue("capability", out value)) return null;
        job.Remove("capability");
        var token = value as string;
        if (token == null || !System.Text.RegularExpressions.Regex.IsMatch(token, @"\A[0-9a-f]{64}\z")) return null;
        using (var sha = System.Security.Cryptography.SHA256.Create()) {
            return BitConverter.ToString(sha.ComputeHash(Encoding.ASCII.GetBytes(token))).Replace("-", "").ToLowerInvariant();
        }
    }

    // Only an exact wait is a non-claiming health check.
    static bool IsProbe(Map job) {
        object value;
        if (!job.TryGetValue("input", out value)) return false;
        var inputJob = value as Map;
        return inputJob != null && inputJob.TryGetValue("action", out value) && (value as string) == "wait"
            && !Flag(job, "capture") && !Flag(job, "release") && !Flag(job, "disconnect");
    }

    static bool Flag(Map job, string key) {
        object value;
        return job.TryGetValue(key, out value) && !Object.Equals(value, false);
    }

    // Check and reserve ownership under the gate to serialize concurrent acquisitions.
    static string Dispatch(Map job, NamedPipeServerStream pipe) {
        string caller = Fingerprint(job);
        if (caller == null) return "{\"error\":\"missing_session\"}";
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (pending == null && expires <= now) owner = null;
        bool other = owner != null && owner != caller;
        if (job.ContainsKey("matchUrl") && (launcher || !Object.Equals(job["matchUrl"], tabUrl)
            || !job.ContainsKey("launcherId") || !Object.Equals(job["launcherId"], launcherId)))
            return "{\"error\":\"wrong_target\"}";
        if (job.ContainsKey("list")) {
            if (other) return occupied;
            return metadata + (pending == null ? "true" : "false") +
                ",\"ownership\":\"" + (owner == null ? "free" : "mine") + "\"}";
        }
        if (other) return "{\"error\":\"tab_owned_by_other\"}";
        if (pending != null) return "{\"error\":\"link_busy\"}";
        if (launcher != (job.ContainsKey("open") || job.ContainsKey("manage"))) return "{\"error\":\"wrong_channel\"}";
        releasing = !launcher && Flag(job, "release");
        bool relinquish = releasing || Flag(job, "disconnect");
        if ((relinquish || Flag(job, "recover")) && owner == null) return "{\"error\":\"not_owner\"}";
        preparedReply = null;
        acquiring = !launcher && Flag(job, "acquire");
        previousOwner = owner;
        previousExpires = expires;
        bool claim = launcher || !IsProbe(job);
        if (!launcher && claim && !relinquish) {
            owner = caller;
            expires = now + LeaseMinutes * 60000L;
        }
        job["owner"] = claim ? caller : owner;
        job["expires"] = launcher ? now + LeaseMinutes * 60000L : expires;
        jobId = Guid.NewGuid().ToString();
        job["id"] = jobId;
        pending = pipe;
        deadline = new Timer(Expire, jobId, DeadlineMs(job), Timeout.Infinite);
        try { Send(job); }
        catch {
            Rollback();
            deadline.Dispose();
            pending = null;
            throw;
        }
        return null;
    }

    static string occupied;
    static string tabUrl;
    static string launcherId;

    static void Handle(object client) {
        var pipe = (NamedPipeServerStream)client;
        try {
            var buffer = new byte[8192];
            int count = 0;
            while (count < buffer.Length) {
                int value = pipe.ReadByte();
                if (value < 0) throw new EndOfStreamException();
                if (value == 10) break;
                buffer[count++] = (byte)value;
            }
            if (count == buffer.Length) throw new InvalidDataException();
            var job = new JavaScriptSerializer().Deserialize<Map>(Encoding.UTF8.GetString(buffer, 0, count));
            string immediate;
            lock (gate) { immediate = Dispatch(job, pipe); }
            if (immediate != null) Reply(pipe, immediate);
        } catch { pipe.Dispose(); }
    }

    static bool started;
    static void Listen() {
        while (true) {
            var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 16,
                PipeTransmissionMode.Byte, PipeOptions.None, 8192, 8192, security);
            if (!started) {
                Send(new { connected = true, protocol = 10 });
                started = true;
            }
            pipe.WaitForConnection();
            ThreadPool.QueueUserWorkItem(Handle, pipe);
        }
    }

    static int Main(string[] args) {
        try {
            var json = new JavaScriptSerializer();
            var ids = json.Deserialize<Map>(File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "origins.json")));
            var hello = json.Deserialize<Map>(ReadMessage());
            if (!hello.ContainsKey("protocol") || Convert.ToInt32(hello["protocol"]) != 10) return 2;
            string browser = (string)hello["browser"];
            string host = (string)hello["host"];
            if (args.Length == 0 || args[0] != "chrome-extension://" + ids[browser] + "/") return 2;
            // Launcher is reserved. Web targets must identify a valid host.
            if (host != "launcher" && Uri.CheckHostName(host) == UriHostNameType.Unknown) return 2;
            string id = Guid.ParseExact((string)hello["connectionId"], "D").ToString();
            launcher = host == "launcher";
            tabUrl = hello.ContainsKey("url") ? hello["url"] as string : null;
            launcherId = hello.ContainsKey("launcherId") ? hello["launcherId"] as string : null;
            if (!launcher && hello.ContainsKey("owner")) {
                owner = hello["owner"] as string;
                expires = Convert.ToInt64(hello["expires"]);
            }
            occupied = json.Serialize(new { browser, host, ownership = "occupied", ready = false });
            object bridgeField;
            var bridgeVersion = hello.TryGetValue("bridgeVersion", out bridgeField) ? bridgeField as string : null;
            metadata = json.Serialize(new { browser, host, launcherId, bridgeVersion, connectionId = id }).TrimEnd('}') + ",\"ready\":";
            // src/link.js and src/unix-host.js use this exact prefix; protocol 10 is independent of package version.
            pipeName = "DJY.v10." + id;
            security = new PipeSecurity();
            security.SetAccessRuleProtection(true, false);
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
                PipeAccessRights.FullControl, AccessControlType.Deny));
            security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,
                PipeAccessRights.FullControl, AccessControlType.Allow));

            new Thread(Listen) { IsBackground = true }.Start();
            while (true) {
                string raw = ReadMessage();
                if (raw.Length < 44 || !raw.StartsWith("{\"id\":\"")) throw new InvalidDataException();
                NamedPipeServerStream pipe;
                lock (gate) {
                    if (!launcher && raw.Substring(7, 36) == "00000000-0000-0000-0000-000000000000") {
                        object value;
                        var update = json.Deserialize<Map>(raw);
                        Uri previous, next;
                        if (update.TryGetValue("tabUrl", out value) && Uri.TryCreate(tabUrl, UriKind.Absolute, out previous)
                            && Uri.TryCreate(value as string, UriKind.Absolute, out next)
                            && previous.Scheme == next.Scheme && previous.Host == next.Host && previous.Port == next.Port
                            && next.UserInfo.Length == 0) tabUrl = value as string;
                        continue;
                    }
                    if (pending == null || jobId != raw.Substring(7, 36)) continue;
                    // Control replies are small. Never parse a large screenshot twice.
                    if (acquiring || releasing || raw.Length < 1024) {
                        var response = json.Deserialize<Map>(raw);
                        object body;
                        var result = response.TryGetValue("result", out body) ? body as Map : null;
                        if (result != null && Flag(result, "unclaimed")) Rollback();
                        else if (acquiring || releasing) {
                            if (result == null || result.ContainsKey("error")) Rollback();
                            else if (acquiring && preparedReply == null) {
                                // Keep the prepared reply and use a fresh ID for the persisted commit acknowledgement.
                                preparedReply = raw;
                                string preparedId = jobId;
                                jobId = Guid.NewGuid().ToString();
                                deadline.Dispose();
                                deadline = new Timer(Expire, jobId, 5000, Timeout.Infinite);
                                Send(new { id = jobId, preparedId, commitLease = true, owner, expires });
                                continue;
                            } else if (acquiring) {
                                if (!Flag(result, "committed")) continue;
                                raw = preparedReply;
                            }
                            else if (Flag(result, "released")) owner = null;
                        }
                    }
                    pipe = pending;
                    pending = null;
                    deadline.Dispose();
                }
                try { Reply(pipe, raw); }
                catch (IOException) { }
            }
        } catch (EndOfStreamException) { return 0; }
        catch { return 1; }
    }
}
