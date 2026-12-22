export class CdpConnection {
  #socket;
  #nextId = 0;
  #pending = new Map();

  static async open(address) {
    const connection = new CdpConnection();
    const socket = connection.#socket = new WebSocket(address);
    socket.addEventListener("message", event => connection.#receive(event.data));
    socket.addEventListener("close", () => connection.close());
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(Error("cdp_connect_timeout"));
        socket.close();
      }, 5000);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(Error("cdp_connect_failed"));
        connection.close();
      });
    });
    return connection;
  }

  #receive(raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    if (message.error) pending.reject(Error("cdp_failed_" + pending.method.replace(".", "_")));
    else pending.resolve(message.result);
  }

  async send(method, params = {}, sessionId) {
    if (this.#socket.readyState !== WebSocket.OPEN) throw Error("cdp_closed");
    const id = ++this.#nextId;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error("cdp_command_timeout")), 12000);
        this.#pending.set(id, { method, resolve, reject });
        this.#socket.send(JSON.stringify({ id, method, params, sessionId }));
      });
    } finally {
      clearTimeout(timer);
      this.#pending.delete(id);
    }
  }

  close() {
    for (const pending of this.#pending.values()) pending.reject(Error("cdp_closed"));
    if (this.#socket.readyState === WebSocket.OPEN) this.#socket.close();
  }
}

export async function withPage(connection, targetId, operation) {
  const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => connection.send(method, params, sessionId);
  const evaluate = async expression => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw Error("page_expression_failed");
    return result.result.value;
  };
  try {
    return await operation({ send, evaluate });
  } finally {
    await connection.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}
