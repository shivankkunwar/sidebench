import { invoke } from "@tauri-apps/api/core";

/**
 * Local-only metric helper. Backend ignores calls unless SIDEBENCH_METRICS_FILE is set.
 */
export function recordMetric(event: string, payload: Record<string, unknown> = {}) {
  void invoke("record_metric", { event, payload }).catch(() => {});
}

export function installErrorMetricHooks() {
  window.addEventListener("error", (e) => {
    recordMetric("js_error", { message: e.message, source: e.filename, line: e.lineno });
  });
  window.addEventListener("unhandledrejection", (e) => {
    recordMetric("js_error", { message: String(e.reason) });
  });
}
