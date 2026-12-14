export function responseDeadline(streaming: boolean, totalMs = 600_000) {
  const controller = new AbortController();
  let kind: "idle" | "total" | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let chunks = 0;
  const abort = (value: "idle" | "total") => {
    kind ??= value;
    controller.abort(
      new DOMException("LLM応答の待機上限に達しました", "TimeoutError"),
    );
  };
  const total = setTimeout(() => abort("total"), totalMs);
  total.unref();
  const arm = () => {
    if (!streaming) return;
    clearTimeout(idle);
    idle = setTimeout(() => abort("idle"), 180_000);
    idle.unref();
  };
  arm();
  return {
    signal: controller.signal,
    cancel: () => controller.abort(),
    touch() {
      chunks++;
      arm();
    },
    get timeoutKind() {
      return kind;
    },
    get receivedChunks() {
      return chunks;
    },
    close() {
      clearTimeout(total);
      clearTimeout(idle);
    },
  };
}
