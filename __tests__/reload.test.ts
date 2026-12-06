import { describe, expect, it, vi } from "vitest";
import { reloadIfReachable } from "@/lib/reload";

const url = "https://pdf-anvil.com/merge-pdf";

describe("reloadIfReachable", () => {
  it("reloads when the server answers", async () => {
    const probe = vi.fn().mockResolvedValue({ ok: true });
    const reload = vi.fn();
    await expect(reloadIfReachable(url, probe, reload)).resolves.toBe(true);
    expect(probe).toHaveBeenCalledWith(url);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads also when the server answers with an error status (it is reachable)", async () => {
    const reload = vi.fn();
    await expect(reloadIfReachable(url, vi.fn().mockResolvedValue({ ok: false, status: 503 }), reload)).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps the page when no answer comes (offline: no browser offline page)", async () => {
    const reload = vi.fn();
    const offline = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(reloadIfReachable(url, offline, reload)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
