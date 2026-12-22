import sys
import http.server, threading, subprocess, json, os, uuid
from pathlib import Path


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"<body>Browser-DJY session smoke test</body>")


server = http.server.HTTPServer(("127.0.0.1", 0), Page)
threading.Thread(target=server.serve_forever, daemon=True).start()


def call(name, command, **args):
    file = Path.cwd() / "runtime" / "test-sessions" / (name + ".session")
    p = subprocess.run(
        [os.environ["COMSPEC"], "/d", "/c", "cli.cmd", "--session-file", str(file)],
        env={**os.environ, "CODEX_THREAD_ID": str(uuid.uuid4())},
        input=json.dumps(dict(command=command, **args)) + "\n",
        capture_output=True,
        text=True,
        timeout=45,
    )
    return json.loads(p.stdout)


def mcp_start(**args):
    file = Path.cwd() / "runtime" / "test-sessions" / "testA.session"
    p = subprocess.Popen(
        [
            str(Path.cwd() / "python/python.exe"),
            "-B",
            "djy.py",
            "--cli-mcp",
            "--session-file",
            str(file),
        ],
        stdin=-1,
        stdout=-1,
        text=True,
        encoding="utf8",
    )

    def rpc(method, params, i):
        msg = dict(jsonrpc="2.0", method=method, params=params)
        if i:
            msg["id"] = i
        p.stdin.write(json.dumps(msg) + "\n")
        p.stdin.flush()
        if i:
            for line in p.stdout:
                obj = json.loads(line)
                if obj.get("id") == i:
                    return obj["result"]
            raise RuntimeError("mcp_closed")

    try:
        rpc(
            "initialize",
            dict(
                protocolVersion="2025-06-18",
                capabilities={},
                clientInfo=dict(name="test", version="1"),
            ),
            1,
        )
        rpc("notifications/initialized", {}, None)
        result = rpc("tools/call", dict(name="browser_start", arguments=args), 2)
        assert not result.get("isError"), result.get("content")
        return dict(ok=True, result=result["structuredContent"])
    finally:
        p.stdin.close()
        assert p.wait(timeout=15) == 0


for browser in ["edge", "chrome"]:
    slot = dict(browser=browser, slot=25)
    assert not call("testA", "status", **slot)["result"]["running"]
    launch = (
        mcp_start if "--mcp" in sys.argv else lambda **kw: call("testA", "start", **kw)
    )
    r = launch(url="http://127.0.0.1:%d/" % server.server_port, **slot)
    if not r["ok"]:
        raise RuntimeError(r["error"])
    a = r["result"]
    auth = dict(**slot, sessionId=a["sessionId"])
    try:
        target = dict(**auth, targetId=a["targetId"])
        s = call("testA", "capture", **target)
        assert s["ok"] and s["result"]["image"]["data"], s.get("error")
        e = call("testB", "capture", **target)
        print(
            browser,
            a["product"],
            len(s["result"]["image"]["data"]),
            e.get("error"),
            flush=True,
        )
        assert e.get("error") == "slot_owned_by_other"
    finally:
        assert call("testA", "stop", **auth)["ok"]
server.shutdown()
