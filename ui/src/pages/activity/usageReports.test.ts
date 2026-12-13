import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api";
import { createReportReader, usageReports, USAGE_REFRESH_MS } from "./usageReports";

vi.mock("../../api", () => ({ api: { usageSources: vi.fn(), importedUsage: vi.fn(), usageDays: vi.fn() } }));
vi.mock("../UsageCharts", () => ({ HEATMAP_DAYS: 371 }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

afterEach(() => vi.useRealTimers());

describe("usage reports", () => {
  it("shares a slow read across remounts and caches from completion", async () => {
    vi.useFakeTimers();
    const first = deferred<number>();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(2);
    const reader = createReportReader<number>(load);
    const initial = reader.read();
    vi.advanceTimersByTime(USAGE_REFRESH_MS * 3);
    expect(reader.read()).toBe(initial);
    expect(load).toHaveBeenCalledTimes(1);
    first.resolve(1);
    expect(await initial).toBe(1);
    expect(await reader.read()).toBe(1);
    vi.advanceTimersByTime(USAGE_REFRESH_MS);
    expect(await reader.read()).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("replaces an invalidated in-flight result (failed=%s)", async (failed) => {
    const first = deferred<number>();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(2);
    const reader = createReportReader<number>(load);
    const initial = reader.read().catch(() => -1);
    reader.invalidate();
    const refreshed = reader.read();
    const remounted = reader.read();
    expect(load).toHaveBeenCalledTimes(1);
    if (failed) first.reject(new Error("retired query failed"));
    else first.resolve(1);
    await initial;
    expect(await refreshed).toBe(2);
    expect(await remounted).toBe(2);
    expect(await reader.read()).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("retries failures without caching an empty report", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(7);
    const reader = createReportReader<number>(load);
    await expect(reader.read()).rejects.toThrow("unavailable");
    expect(await reader.read()).toBe(7);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shares the slow day fallback when sources fail across remounts", async () => {
    usageReports.invalidate();
    const days = deferred<[]>();
    vi.mocked(api.usageSources).mockRejectedValue(new Error("unsupported sources command"));
    vi.mocked(api.usageDays).mockReturnValue(days.promise);
    const loadPage = () => usageReports.sources.read().catch(() => usageReports.days.read());
    const firstPage = loadPage();
    await vi.waitFor(() => expect(api.usageDays).toHaveBeenCalledTimes(1));
    const remountedPage = loadPage();
    await Promise.resolve();
    days.resolve([]);
    expect(await firstPage).toEqual([]);
    expect(await remountedPage).toEqual([]);
    expect(api.usageDays).toHaveBeenCalledTimes(1);
    usageReports.invalidate();
    await usageReports.days.read();
    expect(api.usageDays).toHaveBeenCalledTimes(2);
  });
});
