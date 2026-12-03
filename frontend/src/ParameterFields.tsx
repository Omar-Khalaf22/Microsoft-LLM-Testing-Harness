import { useEffect, useRef, useState } from "react";
import Ajv2020 from "ajv/dist/2020";
import type { ValidateFunction } from "ajv";

const validator = new Ajv2020({ strict: false, allErrors: true, allowUnionTypes: true });
validator.addFormat("date", value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const compiled = new WeakMap<object, ValidateFunction>();
export function parameterProblem(text: string, schema?: Record<string, unknown>): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return "Enter a JSON object.";
    if (schema) {
      let validate = compiled.get(schema);
      if (!validate) { validate = validator.compile(schema); compiled.set(schema, validate); }
      if (!validate(value)) return validate.errors?.map(error => `${error.instancePath || "Parameters"} ${error.message}`).join("; ");
    }
  } catch { return "Correct the parameter values or JSON syntax before saving."; }
}
interface Property { type?: string | string[]; title?: string; description?: string }
interface FieldDraft { enabled: boolean; raw: string }
const label = (name: string) => name.replaceAll("_", " ").replace(/^./, first => first.toUpperCase());
function draftsFrom(text: string, properties: Record<string, Property>, required: string[]) {
  let value: Record<string, unknown> = {};
  try { const parsed: unknown = JSON.parse(text); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) value = parsed as Record<string, unknown>; } catch { /* Invalid advanced JSON remains blocked. */ }
  return Object.fromEntries(Object.entries(properties).map(([key, schema]) => [key, {
    enabled: required.includes(key) || Object.hasOwn(value, key),
    raw: Object.hasOwn(value, key) ? schema.type === "string" ? String(value[key]) : JSON.stringify(value[key], null, 2) : "",
  }]));
}
export default function ParameterFields({ text, schema, onChange, id }: {
  text: string; schema: Record<string, unknown>; onChange: (text: string) => void; id: string;
}) {
  const properties = (schema.properties ?? {}) as Record<string, Property>;
  const required = (schema.required ?? []) as string[];
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>(() => draftsFrom(text, properties, required));
  const emitted = useRef(text);
  useEffect(() => {
    if (emitted.current !== text) { emitted.current = text; setDrafts(draftsFrom(text, properties, required)); }
  }, [text, schema]);
  function change(key: string, patch: Partial<FieldDraft>) {
    const next = { ...drafts, [key]: { ...drafts[key], ...patch } };
    setDrafts(next);
    let serialized = "";
    try {
      const value: Record<string, unknown> = {};
      for (const [name, field] of Object.entries(next)) {
        if (!field.enabled) continue;
        const type = properties[name].type;
        const parsed: unknown = type === "string" ? field.raw : JSON.parse(field.raw);
        if ((type === "number" || type === "integer") && (typeof parsed !== "number" || !Number.isFinite(parsed))) throw new Error();
        if (type === "integer" && !Number.isInteger(parsed)) throw new Error();
        if (type === "boolean" && typeof parsed !== "boolean") throw new Error();
        value[name] = parsed;
      }
      serialized = JSON.stringify(value, null, 2);
    } catch { /* An incomplete field invalidates the parent instead of reusing its last valid value. */ }
    emitted.current = serialized;
    onChange(serialized);
  }
  if (!Object.keys(properties).length) return <p className="muted">No parameters required.</p>;
  return <div className="parameter-fields">
    {Object.entries(properties).map(([name, property]) => {
      const field = drafts[name] ?? { enabled: required.includes(name), raw: "" };
      const fieldId = `${id}-${name}`;
      const fieldLabel = `${property.title ?? label(name)}${required.includes(name) ? " (required)" : ""}`;
      return <div className="parameter-field" key={name}>
        {!required.includes(name) && <label className="check-field optional-parameter">
          <input type="checkbox" checked={field.enabled} onChange={event => change(name, { enabled: event.target.checked })} />Use {label(name)}
        </label>}
        <label className="field" htmlFor={fieldId}>
          <span>{property.title ?? label(name)}{required.includes(name) ? " (required)" : ""}</span>
          {property.type === "boolean" ? <select id={fieldId} aria-label={fieldLabel} value={field.raw} disabled={!field.enabled}
            onChange={event => change(name, { raw: event.target.value })}>
            <option value="">Choose true or false</option><option value="true">True</option><option value="false">False</option>
          </select> : ["string", "number", "integer"].includes(String(property.type)) ?
            <input id={fieldId} aria-label={fieldLabel} type="text" inputMode={property.type === "number" || property.type === "integer" ? "decimal" : undefined}
              value={field.raw} disabled={!field.enabled} onChange={event => change(name, { raw: event.target.value })} /> :
            <textarea id={fieldId} aria-label={fieldLabel} rows={3} spellCheck={false} value={field.raw} disabled={!field.enabled}
              onChange={event => change(name, { raw: event.target.value })} />}
          {property.description && <small className="muted">{property.description}</small>}
          {(!property.type || Array.isArray(property.type) || ["array", "object"].includes(String(property.type))) &&
            <small className="muted">JSON value: preserve quotes, arrays, objects, false, 0 and null.</small>}
        </label>
      </div>;
    })}
  </div>;
}
