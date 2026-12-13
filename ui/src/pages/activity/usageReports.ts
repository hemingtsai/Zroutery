import { api } from "../../api";
import { HEATMAP_DAYS } from "../UsageCharts";

export const USAGE_REFRESH_MS = 10_000;

/** Share slow reads across page remounts; mutations retire even an in-flight result. */
export function createReportReader<T>(load: () => Promise<T>) {
  let generation = 0;
  let cached: { value: T; at: number } | undefined;
  let pending: { generation: number; promise: Promise<T> } | undefined;

  const read = (): Promise<T> => {
    if (pending) {
      if (pending.generation === generation) return pending.promise;
      // A clear/import happened during this read. Finish it before starting a
      // fresh one, including when the retired read failed.
      return pending.promise.then(read, read);
    }
    if (cached && Date.now() - cached.at < USAGE_REFRESH_MS) {
      return Promise.resolve(cached.value);
    }
    const started = generation;
    const promise = load().then((value) => {
      if (generation === started) cached = { value, at: Date.now() };
      return value;
    }).finally(() => {
      pending = undefined;
    });
    pending = { generation: started, promise };
    return promise;
  };

  return {
    read,
    invalidate() {
      generation++;
      cached = undefined;
    },
  };
}

const sources = createReportReader(() => api.usageSources(HEATMAP_DAYS));
const imported = createReportReader(() => api.importedUsage(HEATMAP_DAYS));
const days = createReportReader(() => api.usageDays(HEATMAP_DAYS));

export const usageReports = {
  sources,
  imported,
  days,
  invalidate() {
    sources.invalidate();
    imported.invalidate();
    days.invalidate();
  },
};
