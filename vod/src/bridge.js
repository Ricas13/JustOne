import http from "node:http";

// Calls to the plugin inside Dispatcharr.
export class Bridge {
  constructor({ url, key }) {
    const u = new URL(url);
    Object.assign(this, { host: u.hostname, port: Number(u.port || 80), key });
    this.agent = new http.Agent({ keepAlive: false });
  }

  call(action, params = {}, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const body = JSON.stringify({ action, params });
      const fail = (message) => reject(Object.assign(new Error(message), { bridge: true }));
      const request = http.request({
        host: this.host, port: this.port, agent: this.agent, method: "POST", path: "/", timeout: timeoutMs,
        headers: { "x-bridge-key": this.key, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      }, (response) => {
        const parts = [];
        response.on("data", (x) => parts.push(x));
        response.on("error", () => fail("Dispatcharr bridge stopped answering"));
        response.on("end", () => {
          let data;
          try { data = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return fail("Dispatcharr bridge gave an unusable answer"); }
          if (response.statusCode === 403) return fail("Dispatcharr bridge refused the key");
          if (response.statusCode !== 200) return fail(`Dispatcharr bridge error (${data.error || response.statusCode})`);
          return resolve(data);
        });
      });
      request.on("timeout", () => request.destroy());
      request.on("error", () => fail("Dispatcharr bridge is not reachable: is the plugin installed and enabled?"));
      request.end(body);
    });
  }
}
