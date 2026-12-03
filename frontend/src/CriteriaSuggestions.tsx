import { useState } from "react";
import { customRubricMethod } from "./api";
import type { CriterionConfiguration, CriterionDefinition, CustomRules } from "./api";
import CriterionPicker from "./CriterionPicker";
import ParameterFields, { parameterProblem } from "./ParameterFields";
import { titleCase } from "./titleCase";
import InfoTip from "./InfoTip";
export interface CriterionDraft {
  criterion_id: string;
  method?: string;
  custom?: CustomRules;
  parametersText: string;
  weightText: string;
  included: boolean;
  reason?: string;
  manual?: boolean;
  critical?: boolean;
  criticalMinimumText?: string;
}
type RowProblems = Partial<Record<"parameters" | "weight" | "title" | "rules" | "reference" | "critical", string>>;

export function criterionDraft(config: CriterionConfiguration): CriterionDraft {
  const p = config.parameters;
  return {
    criterion_id: config.criterion_id,
    method: config.method,
    custom: config.method ? {
      title: String(p.title ?? ""),
      instructions: String(p.instructions ?? ""),
      reference_evidence: String(p.reference_evidence ?? ""),
      requires_reference: p.requires_reference === true,
    } : undefined,
    parametersText: JSON.stringify(p, null, 2),
    weightText: String(config.weight),
    included: true,
    critical: config.critical ?? false,
    criticalMinimumText: String(config.critical_minimum_percent ?? 100),
  };
}

export function rowProblems(row: CriterionDraft, definition?: CriterionDefinition): RowProblems {
  const problems: RowProblems = {};
  if (row.custom) {
    if (!row.custom.title.trim()) problems.title = "Enter a criterion title.";
    if (!row.custom.instructions.trim()) problems.rules = "Enter scoring instructions.";
    if (row.custom.requires_reference && !row.custom.reference_evidence.trim())
      problems.reference = "Enter reference evidence for factual verification.";
  } else {
    const problem = parameterProblem(row.parametersText, definition?.parameter_schema);
    if (problem) problems.parameters = problem;
  }
  if (row.custom && row.critical) {
    const raw = row.criticalMinimumText ?? "100";
    const value = Number(raw);
    if (!raw.trim() || !Number.isFinite(value) || value < 0 || value > 100 || Math.abs(value * 100 - Math.round(value * 100)) > 1e-8)
      problems.critical = "Enter a minimum from 0 to 100, with at most two decimals.";
  }
  const points = Number(row.weightText);
  if (row.weightText.trim() === "" || !Number.isFinite(points) || points <= 0 || points > 100)
    problems.weight = "Enter points above 0 and up to 100.";
  else if (Math.abs(points * 100 - Math.round(points * 100)) > 1e-8)
    problems.weight = "Use at most two decimal places.";
  return problems;
}
export default function CriteriaSuggestions({
  catalog,
  rows,
  onChange,
  disabled,
}: {
  catalog: CriterionDefinition[];
  rows: CriterionDraft[];
  onChange: (rows: CriterionDraft[]) => void;
  disabled: boolean;
}) {
  const [addId, setAddId] = useState("");
  const available = catalog.filter((c) => !rows.some((r) => r.criterion_id === c.id));
  const selected = available.find((c) => c.id === addId);
  function change(index: number, patch: Partial<CriterionDraft>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch, manual: true } : row)));
  }
  function nextWeight() {
    const remaining =
      100 -
      rows
        .filter((r) => r.included)
        .reduce((s, r) => s + Number(r.weightText || 0), 0);
    return String(remaining > 0 ? Number(remaining.toFixed(2)) : 1);
  }
  function add() {
    if (!selected) return;
    onChange([
      ...rows,
      {
        criterion_id: selected.id,
        parametersText: JSON.stringify(selected.example_parameters, null, 2),
        weightText: nextWeight(),
        included: true,
      },
    ]);
    setAddId("");
  }
  function addCustom() {
    onChange([...rows, {
      criterion_id: `custom_${crypto.randomUUID().replaceAll("-", "")}`,
      method: customRubricMethod,
      custom: { title: "", instructions: "", reference_evidence: "", requires_reference: false },
      parametersText: "",
      weightText: nextWeight(),
      included: true,
    }]);
  }
  return (
    <section className="criteria-editor" aria-labelledby="criteria-title">
      <div className="title-row">
        <h3 id="criteria-title">Criteria to Evaluate</h3>
        <InfoTip label="About criteria">
          Review each condition, edit its parameters, and allocate exactly 100.00 points.
        </InfoTip>
      </div>
      <div className="allocation-summary" role="status">
        {rows.filter(row => row.included).length} selected · {rows.filter(row => row.included).reduce((sum, row) => sum + (Number(row.weightText) || 0), 0).toFixed(2)} / 100 points allocated
      </div>
      {rows.length > 0 && (
        <label className="check-field include-all">
          <input
            type="checkbox"
            disabled={disabled}
            checked={rows.every((r) => r.included)}
            onChange={(e) => onChange(rows.map((r) => ({ ...r, included: e.target.checked })))}
          />
          Include All
        </label>
      )}
      <div className="criteria-grid" hidden={rows.length === 0}>
      {rows.map((row, index) => {
        const def = catalog.find((c) => c.id === row.criterion_id);
        const problems = row.included ? rowProblems(row, def) : {};
        const title = row.custom ? row.custom.title.trim() || "Custom Criterion" : titleCase(def?.name ?? row.criterion_id);
        // Only included criteria are saved and run, so only they are numbered. This keeps each
        // number the same here, in the results and in comparisons.
        const number = row.included ? rows.slice(0, index + 1).filter((r) => r.included).length : null;
        const parametersError = `parameters-error-${row.criterion_id}`;
        const weightError = `points-error-${row.criterion_id}`;
        return (
          <fieldset
            className={`criterion-editor${row.custom ? " custom-criterion" : ""}`}
            key={row.criterion_id}
            data-criterion-id={row.criterion_id}
            disabled={disabled}
          >
            <legend>
              <span className="criterion-name">
                <span>{number === null ? title : `${number}. ${title}`}</span>
                {row.custom && (
                  <InfoTip label={`About ${title}`}>
                    <span className="info-line">{CUSTOM_DESCRIPTION}</span>
                  </InfoTip>
                )}
                {(def?.description || row.reason) && (
                  <InfoTip label={`About ${title}`}>
                    {def?.description && <span className="info-line">{def.description}</span>}
                    {row.reason && <span className="info-line">Suggested because: {row.reason}</span>}
                  </InfoTip>
                )}
              </span>
            </legend>
            <div className="criterion-edit-fields">
              {row.custom && (
                <CustomTitle
                  row={row.custom}
                  id={row.criterion_id}
                  problems={problems}
                  onChange={(patch) => change(index, { custom: { ...row.custom!, ...patch } })}
                />
              )}
              {!row.custom && <div>
                <ParameterFields text={row.parametersText} schema={def?.parameter_schema ?? {}}
                  id={row.criterion_id} onChange={(value) => change(index, { parametersText: value })} />
                <details className="advanced-parameters"><summary>Advanced parameter JSON</summary>
                  <label className="field"><span>Parameters (JSON)</span>
                    <textarea className="parameter-input" spellCheck={false} rows={4} value={row.parametersText}
                      aria-invalid={!!problems.parameters} aria-describedby={problems.parameters ? parametersError : undefined}
                      onChange={(e) => change(index, { parametersText: e.target.value })} />
                  </label>
                </details>
                {problems.parameters && <p id={parametersError} className="error-text" role="alert">{problems.parameters}</p>}
              </div>}
              <label className="field">
                <span>Points</span>
                <input
                  type="number"
                  aria-label={`Maximum points for ${title}`}
                  min="0.01"
                  max="100"
                  step="0.01"
                  value={row.weightText}
                  aria-invalid={problems.weight ? true : undefined}
                  aria-describedby={problems.weight ? weightError : undefined}
                  onChange={(e) =>
                    change(index, { weightText: e.target.value })
                  }
                />
                {problems.weight && (
                  <span id={weightError} className="error-text" role="alert">
                    {problems.weight}
                  </span>
                )}
              </label>
            </div>
            {row.custom && (
              <CustomBody
                row={row.custom}
                id={row.criterion_id}
                problems={problems}
                onChange={(patch) => change(index, { custom: { ...row.custom!, ...patch } })}
              />
            )}
            {!row.custom && <details>
              <summary>Parameter Format</summary>
              <pre className="parameter-schema">
                {JSON.stringify(def?.parameter_schema ?? {}, null, 2)}
              </pre>
            </details>}
            <div className="critical-settings">
              <label className="check-field"><input type="checkbox" checked={row.critical ?? false}
                aria-label={`Critical (mandatory): ${title}`}
                onChange={e => change(index, { critical: e.target.checked })} />Critical (mandatory)</label>
              {row.custom && row.critical && <label className="field"><span>Minimum Passing (%)</span>
                <input type="number" min="0" max="100" step="0.01" value={row.criticalMinimumText ?? "100"}
                  aria-label="Minimum Passing (%)"
                  aria-invalid={!!problems.critical} onChange={e => change(index, { criticalMinimumText: e.target.value })} />
                <small className="muted">Percentage of this criterion’s available points earned.</small>
                {problems.critical && <span className="error-text" role="alert">{problems.critical}</span>}
              </label>}
            </div>
            <div className="criterion-actions">
              <label className="check-field">
                <input
                  type="checkbox"
                  aria-label={`Include ${title}`}
                  checked={row.included}
                  onChange={(e) => change(index, { included: e.target.checked })}
                />
                Include
              </label>
              <button
                type="button"
                className="text-button"
                aria-label={`Remove ${title}`}
                onClick={() => onChange(rows.filter((_, i) => i !== index))}
              >
                Remove
              </button>
            </div>
          </fieldset>
        );
      })}
      </div>
      {rows.length === 0 && (
        <p className="muted">
          Generate suggestions above or add a criterion below.
        </p>
      )}
      <div className="add-criterion">
        <CriterionPicker
          options={available}
          selectedId={selected?.id ?? ""}
          onSelect={setAddId}
          disabled={disabled}
        />
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || !selected}
          onClick={add}
        >
          Add Criterion
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || rows.length >= 100}
          onClick={addCustom}
        >
          Add Custom Criterion
        </button>
      </div>
    </section>
  );
}

const CUSTOM_DESCRIPTION =
  "Write your own scoring rules. A model judge scores each response against your instructions.";
const RULES_HINT = "Describe what earns full, partial, and zero credit. Include edge cases in these rules.";
const REFERENCE_HINT = "Only the judge receives this text. Supply a reference when verifying factual claims.";

interface CustomProps {
  row: CustomRules;
  id: string;
  problems: RowProblems;
  onChange: (patch: Partial<CustomRules>) => void;
}

const fieldError = (id: string, problems: RowProblems, field: keyof RowProblems) =>
  problems[field] && (
    <span className="error-text" id={`${id}-${field}-error`} role="alert">{problems[field]}</span>
  );
const describedBy = (id: string, problems: RowProblems, field: keyof RowProblems) =>
  problems[field] ? `${id}-${field}-error` : undefined;

function CustomTitle({ row, id, problems, onChange }: CustomProps) {
  return (
    <div className="field">
      <label htmlFor={`${id}-title`}>Criterion Title</label>
      <input id={`${id}-title`} maxLength={100} value={row.title}
        aria-invalid={!!problems.title} aria-describedby={describedBy(id, problems, "title")}
        onChange={(e) => onChange({ title: e.target.value })} />
      {fieldError(id, problems, "title")}
    </div>
  );
}

function CustomBody({ row, id, problems, onChange }: CustomProps) {
  return (
    <div className="custom-criterion-fields">
      <div className="field">
        <label htmlFor={`${id}-rules`}>Scoring Instructions</label>
        <textarea id={`${id}-rules`} rows={4} maxLength={6000} value={row.instructions} placeholder={RULES_HINT}
          aria-invalid={!!problems.rules} aria-describedby={describedBy(id, problems, "rules")}
          onChange={(e) => onChange({ instructions: e.target.value })} />
        {fieldError(id, problems, "rules")}
      </div>
      <label className="check-field">
        <input type="checkbox" checked={row.requires_reference}
          onChange={(e) => onChange({ requires_reference: e.target.checked })} />
        Verifies Factual Claims
      </label>
      <div className="field">
        <label htmlFor={`${id}-reference`}>Judge-Only Reference Evidence or Example Answer</label>
        <textarea id={`${id}-reference`} rows={3} maxLength={10000} value={row.reference_evidence} placeholder={REFERENCE_HINT}
          aria-invalid={!!problems.reference} aria-describedby={describedBy(id, problems, "reference")}
          onChange={(e) => onChange({ reference_evidence: e.target.value })} />
        {fieldError(id, problems, "reference")}
      </div>
    </div>
  );
}
