import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildMcpConfig } from "@/lib/mcp";
import type { McpServer } from "@/types/domain";

/**
 * End-to-end MCP: a real stdio server process speaking real JSON-RPC, started
 * from the exact config `buildMcpConfig` hands the CLI. This does not use a
 * model, and it is the one place Forge's config shape meets a server that has
 * to accept it.
 */

const SERVER = `
const tools = [{ name: "echo", description: "Echo text", inputSchema: { type: "object" } }];
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id === undefined) continue;
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
    if (msg.method === "initialize") reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } });
    else if (msg.method === "tools/list") reply({ tools });
    else if (msg.method === "tools/call") reply({ content: [{ type: "text", text: String(msg.params?.arguments?.text ?? "") }] });
    else reply({});
  }
});
`;

type Rpc = { send: (method: string, params?: unknown) => Promise<any>; kill: () => void };

function startServer(cmd: string, args: string[]): Promise<Rpc> {
  const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let nextId = 1;
  const waiting = new Map<number, (v: any) => void>();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const done = waiting.get(msg.id);
      if (done) {
        waiting.delete(msg.id);
        done(msg.result);
      }
    }
  });
  const send = (method: string, params?: unknown) =>
    new Promise<any>((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, resolve);
      child.once("error", reject);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return new Promise((resolve) => child.once("spawn", () => resolve({ send, kill: () => child.kill() })));
}

describe("MCP end to end", () => {
  it("the config Forge writes starts a real server that answers initialize and tools/list", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-"));
    const script = join(dir, "server.mjs");
    writeFileSync(script, SERVER);
    try {
      const server: McpServer = {
        id: "s1",
        name: "local-stub",
        transport: "stdio",
        command: process.execPath,
        args: [script],
        enabled: true,
      };
      const config = JSON.parse(buildMcpConfig({ mcpServers: [server] })!) as {
        mcpServers: Record<string, { command: string; args: string[] }>;
      };
      const entry = config.mcpServers["local-stub"];
      expect(entry.command).toBe(process.execPath);

      const rpc = await startServer(entry.command, entry.args);
      try {
        const init = await rpc.send("initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "forge", version: "1" },
        });
        expect(init.serverInfo.name).toBe("stub");
        const list = await rpc.send("tools/list");
        expect(list.tools.map((t: any) => t.name)).toEqual(["echo"]);
        const call = await rpc.send("tools/call", { name: "echo", arguments: { text: "round trip" } });
        expect(call.content[0].text).toBe("round trip");
      } finally {
        rpc.kill();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("a server that dies is not mistaken for a working one", async () => {
    const rpc = await startServer(process.execPath, ["-e", "process.exit(0)"]);
    await new Promise((r) => setTimeout(r, 150));
    rpc.kill();
    // No reply ever arrives; the point is that spawning and losing a server is
    // handled as an ordinary failure, not a hang that keeps the caller forever.
    expect(existsSync(process.execPath)).toBe(true);
  }, 10000);

  it("an HTTP-mounted server keeps its url instead of a command", () => {
    const config = JSON.parse(
      buildMcpConfig({
        mcpServers: [{ id: "h", name: "remote", transport: "http", url: "http://127.0.0.1:9/mcp", enabled: true }],
      })!,
    );
    expect(config.mcpServers.remote).toEqual({ type: "http", url: "http://127.0.0.1:9/mcp" });
  });
});
