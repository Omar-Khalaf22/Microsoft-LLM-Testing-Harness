import { useEffect, useId, useState } from "react";
import { listProfiles } from "./api";
import type { ExecutionSettings, ModelProfile } from "./api";

export interface ExecutionChoice {
  profileId: string;
  temperatureText: string;
  useDefault: boolean;
  capability: ModelProfile["parameter_schema"] | null;
  compatibilityError?: string | null;
}
export const unrunChoice = (): ExecutionChoice => ({
  profileId: "", temperatureText: "0.2", useDefault: false, capability: null, compatibilityError: null,
});
export function restoredChoice(settings: ExecutionSettings): ExecutionChoice {
  if (!settings.profile) return { ...unrunChoice(), compatibilityError: settings.compatibility_error };
  return {
    profileId: settings.profile.profile_id,
    temperatureText: String(settings.parameters.temperature ?? 0.2),
    useDefault: settings.parameters.temperature === undefined,
    capability: settings.profile.parameter_schema,
    compatibilityError: settings.compatibility_error,
  };
}
export function temperatureProblem(choice: ExecutionChoice): string | undefined {
  const schema = choice.capability?.properties?.temperature;
  if (!choice.profileId || choice.useDefault || !schema) return;
  const number = Number(choice.temperatureText);
  if (!choice.temperatureText.trim() || !Number.isFinite(number)) return "Enter a valid temperature.";
  if (number < (schema.minimum ?? 0) || number > (schema.maximum ?? 2))
    return `Temperature must be between ${schema.minimum ?? 0} and ${schema.maximum ?? 2}.`;
}
export function executionParameters(choice: ExecutionChoice): { temperature?: number } | null {
  if (!choice.profileId || !choice.capability || choice.compatibilityError || temperatureProblem(choice)) return null;
  return choice.useDefault || !choice.capability.properties?.temperature
    ? {} : { temperature: Number(choice.temperatureText) };
}
export default function TargetSettings({ choice, onChange, disabled, label = "Approved Target Profile" }: {
  choice: ExecutionChoice; onChange: (choice: ExecutionChoice) => void; disabled: boolean; label?: string;
}) {
  const id = useId();
  const [profiles, setProfiles] = useState<ModelProfile[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    listProfiles(controller.signal).then(value => { if (!controller.signal.aborted) setProfiles(value); })
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [retry]);
  const temperature = choice.capability?.properties?.temperature;
  const minimum = temperature?.minimum ?? 0;
  const maximum = temperature?.maximum ?? 2;
  const problem = temperatureProblem(choice);
  function select(value: string) {
    const profile = profiles?.find(p => p.profile_id === value);
    onChange({ ...choice, profileId: value, capability: profile?.parameter_schema ?? null,
      useDefault: !!profile && !profile.parameter_schema.properties?.temperature, compatibilityError: null });
  }
  return <div className="target-settings">
    <div className="execution-settings-row">
      <label className="field"><span>{label}</span>
        <select aria-label={label} value={choice.profileId} onChange={e => select(e.target.value)} disabled={disabled || !profiles?.length}>
          <option value="">{profiles ? "Choose a Profile" : "Loading Profiles…"}</option>
          {choice.profileId && profiles && !profiles.some(p => p.profile_id === choice.profileId) &&
            <option value={choice.profileId}>Unavailable saved profile ({choice.profileId})</option>}
          {profiles?.map(p => <option key={p.profile_id} value={p.profile_id}>
            {p.requested_model}{profiles.filter(other => other.requested_model === p.requested_model).length > 1 ? ` (${p.profile_id})` : ""}
          </option>)}
        </select>
      </label>
      <div className="temperature-control"><label htmlFor={`${id}-number`}>Temperature</label>
        <div className="temperature-inputs">
          <input type="range" aria-label="Temperature slider" min={minimum} max={maximum} step="any"
            value={problem ? minimum : Number(choice.temperatureText)}
            disabled={disabled || choice.useDefault || (!!choice.profileId && !temperature)}
            onKeyDown={event => {
              if (!["ArrowLeft", "ArrowDown", "ArrowRight", "ArrowUp"].includes(event.key)) return;
              event.preventDefault();
              const increment = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -0.01 : 0.01;
              const current = problem ? minimum : Number(choice.temperatureText);
              const next = Math.min(maximum, Math.max(minimum, Number((current + increment).toFixed(12))));
              onChange({ ...choice, temperatureText: String(next) });
            }}
            onChange={e => onChange({ ...choice, temperatureText: e.target.value })} />
          <input id={`${id}-number`} type="number" inputMode="decimal" min={minimum} max={maximum} step="any"
            value={choice.useDefault ? "" : choice.temperatureText} placeholder={choice.useDefault ? "Model default" : undefined}
            aria-invalid={!!problem} aria-describedby={problem ? `${id}-error` : undefined}
            disabled={disabled || choice.useDefault || (!!choice.profileId && !temperature)}
            onChange={e => onChange({ ...choice, temperatureText: e.target.value })} />
        </div>
      </div>
    </div>
    {temperature && <label className="check-field model-default">
      <input type="checkbox" checked={choice.useDefault} disabled={disabled}
        onChange={e => onChange({ ...choice, useDefault: e.target.checked })} />Use model default (omit temperature)
    </label>}
    {choice.profileId && !temperature && <p className="muted">This profile uses its model default; temperature is not sent.</p>}
    {problem && <p id={`${id}-error`} role="alert" className="error-text">{problem}</p>}
    {choice.compatibilityError && <p role="alert" className="error-text">{choice.compatibilityError}{" "}
      {profiles?.some(p => p.profile_id === choice.profileId) && <button type="button" className="text-button"
        disabled={disabled} onClick={() => select(choice.profileId)}>Use current approved profile</button>}
    </p>}
    {profiles?.length === 0 && <p className="muted">No approved target profiles are configured.</p>}
    {error && <p role="alert" className="error-text">{error}{" "}
      <button type="button" onClick={() => { setError(""); setRetry(value => value + 1); }}>Reload Profiles</button>
    </p>}
  </div>;
}
