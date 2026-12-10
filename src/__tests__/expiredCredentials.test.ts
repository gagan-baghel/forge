import { describe, expect, it } from "vitest";
import { friendlyCcError } from "@/lib/claudeCode";

// The exact text Claude Code 2.1.323 printed when its login had expired,
// captured from a real run on this machine.
const EXPIRED =
  "Failed to authenticate: this login reached its time limit and cannot be renewed. " +
  "Run `claude auth login` to sign in again, or use `claude setup-token` and set " +
  "CLAUDE_CODE_OAUTH_TOKEN for unattended jobs";

describe("expired Claude Code credentials", () => {
  it("turns the CLI's expiry message into the setup-token hint", () => {
    const friendly = friendlyCcError(EXPIRED);
    expect(friendly).toContain("setup-token");
    expect(friendly).toContain("Settings → Runtime");
    // The hint must not leak the raw credential chatter to the chat.
    expect(friendly).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
  });

  it("maps a plain 401 the same way", () => {
    expect(friendlyCcError("401")).toContain("setup-token");
  });

  it("distinguishes never-signed-in from expired", () => {
    const signedOut = friendlyCcError("Not logged in. Please run /login");
    expect(signedOut).toContain("isn't signed in");
    expect(signedOut).not.toContain("setup-token");
  });

  it("passes an unrelated error through untouched", () => {
    expect(friendlyCcError("disk I/O error")).toBe("disk I/O error");
  });
});
