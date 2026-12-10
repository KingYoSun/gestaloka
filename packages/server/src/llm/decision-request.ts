export type DecisionQuestion = {
  instructions: string;
  criteria: { true: string; false: string };
};
export function decisionRequest(
  model: string,
  state: unknown,
  questions: Record<string, DecisionQuestion>,
) {
  return {
    model,
    state,
    questions: Object.fromEntries(
      Object.entries(questions).map(([key, q]) => [
        key,
        { type: "noul", ...q },
      ]),
    ),
  };
}
