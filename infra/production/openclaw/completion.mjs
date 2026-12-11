function providerFailed(error) {
  if (error.name === "AbortError") return false;
  if (typeof error.code === "string" && error.code.startsWith("LLM_"))
    return error.code === "LLM_COMPLETION_FAILED";
  const status = error.status ?? error.statusCode;
  if (status)
    return (
      [401, 402, 403, 408, 429].includes(status) ||
      (status >= 500 && status < 600)
    );
  return /\b(?:401|402|403|408|429|5\d\d|ECONNREFUSED|ETIMEDOUT)\b|rate.?limit|usage limit|quota|cooldown|no available auth profile|no (?:api key|credentials)|token (?:refresh failed|expired)|fetch failed|provider unavailable/i.test(
    error.message,
  );
}

// Direct plugin completions select one model. Unlike agent turns, they don't run
// the configured model fallback chain themselves.
export async function complete(api, request) {
  const agents = api.config?.agents;
  const selection =
    agents?.entries?.[request.agentId]?.model ?? agents?.defaults?.model;
  const primary =
    typeof selection === "string" ? selection : selection?.primary;
  const fallbacks = [...new Set(selection?.fallbacks ?? [])].filter(
    (model) => model !== primary,
  );
  for (const [index, model] of [undefined, ...fallbacks].entries()) {
    const call = model
      ? {
          ...request,
          model,
          requiredAuthMode:
            model.split("/")[0] === primary?.split("/")[0]
              ? request.requiredAuthMode
              : undefined,
        }
      : request;
    try {
      const result = await api.runtime.llm.complete(call);
      if (result.stopReason !== "error" || index === fallbacks.length)
        return result;
    } catch (error) {
      if (
        index === fallbacks.length ||
        request.signal?.aborted ||
        !providerFailed(error)
      )
        throw error;
    }
    api.logger?.warn("GESTALOKA switching model to " + fallbacks[index]);
  }
}
