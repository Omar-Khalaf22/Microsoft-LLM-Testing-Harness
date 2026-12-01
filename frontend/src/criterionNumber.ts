import type { CriterionResult, RunResponse } from "./api";

// A criterion's number is its place in the rubric the run was scored against, which matches its
// number in the editor. Runs saved without a rubric are numbered in the order of their results.
export function criterionNumber(run: RunResponse, c: CriterionResult) {
  const saved = run.metadata.criteria?.findIndex((item) => item.criterion_id === c.criterion_id) ?? -1;
  return (saved >= 0 ? saved : run.criteria.indexOf(c)) + 1;
}
