import { useEffect, useId, useState } from "react";
import type { KeyboardEvent } from "react";
import type { CriterionDefinition } from "./api";

const searchText = (value: string) => value.toLowerCase().replace(/[_/-]+/g, " ");
export function criterionGroup(option: CriterionDefinition): string {
  const id = option.id;
  if (id.startsWith("json_") || id === "valid_json" || id.startsWith("schema_")) return "JSON Evaluators";
  if (["tool_call_accuracy", "tool_selection", "function_argument_validation"].includes(id)) return "Tools / Functions";
  if (option.category === "performance" || ["code_execution", "unit_test_pass"].includes(id)) return "Execution / Performance";
  if (option.category === "safety") return "Safety / Privacy";
  if (option.category === "rag" || /source|citation|grounding|faithfulness/.test(id)) return "Sources / Retrieval";
  if (/multi_turn|memory|history/.test(id)) return "Conversation / Memory";
  if (option.category === "numerical" || /reasoning|contradiction|confidence|uncertainty/.test(id)) return "Reasoning / Numbers";
  if (/language|grammar|spelling|tone|sentiment|reading|clarity|coherence|conciseness|translation/.test(id)) return "Language / Style";
  if (option.category === "structure" || id === "format_compliance") return "Structure / Format";
  return "Content";
}
export default function CriterionPicker({ options, selectedId, onSelect, disabled }: {
  options: CriterionDefinition[]; selectedId: string; onSelect: (id: string) => void; disabled: boolean;
}) {
  const id = useId();
  const treeId = `${id}-options`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [active, setActive] = useState("");
  const words = searchText(query).trim().split(/\s+/).filter(Boolean);
  const groups = [...new Set(options.map(criterionGroup))].sort().map(name => ({ name,
    children: options.filter(option => criterionGroup(option) === name && words.every(word =>
      searchText(`${option.name} ${option.id} ${option.category} ${name} ${option.description}`).includes(word))),
  })).filter(group => group.children.length);
  const isExpanded = (name: string) => words.length > 0 || expanded.has(name);
  const groupKey = (name: string) => `group-${name.replace(/\W/g, "-")}`;
  const visible = groups.flatMap(group => [
    { key: groupKey(group.name), group: group.name, option: null as CriterionDefinition | null },
    ...(isExpanded(group.name) ? group.children.map(option => ({ key: option.id, group: group.name, option })) : []),
  ]);
  const activeIndex = visible.findIndex(item => item.key === active);
  const activeId = open && activeIndex >= 0 ? `${treeId}-${active}` : undefined;
  const selected = options.find(option => option.id === selectedId);
  useEffect(() => { if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" }); }, [activeId]);
  function close() { setOpen(false); setQuery(""); setActive(""); }
  function toggle(name: string) {
    setExpanded(previous => { const next = new Set(previous); if (next.has(name)) next.delete(name); else next.add(name); return next; });
  }
  function select(optionId: string) { onSelect(optionId); close(); }
  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    const item = visible[activeIndex];
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault(); setOpen(true); if (!visible.length) return;
      const index = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 :
        event.key === "ArrowDown" ? (activeIndex + 1) % visible.length : (activeIndex <= 0 ? visible.length - 1 : activeIndex - 1);
      setActive(visible[index].key);
    } else if (event.key === "ArrowRight" && item && !item.option) {
      event.preventDefault(); setExpanded(previous => new Set([...previous, item.group]));
    } else if (event.key === "ArrowLeft" && item) {
      event.preventDefault(); if (item.option) setActive(groupKey(item.group));
      else setExpanded(previous => new Set([...previous].filter(name => name !== item.group)));
    } else if (event.key === "Enter") {
      event.preventDefault(); const leaves = visible.filter(row => row.option);
      if (!open) setOpen(true);
      else if (item?.option) select(item.option.id);
      else if (item) toggle(item.group);
      else if (leaves.length === 1) select(leaves[0].option!.id);
      else if (visible.length) setActive(visible[0].key);
    }
  }
  return <div className="field criterion-picker">
    <label htmlFor={id}>Add a Supported Criterion</label>
    <input id={id} type="search" role="combobox" aria-autocomplete="list" aria-haspopup="tree"
      aria-expanded={open && !disabled} aria-controls={treeId} aria-activedescendant={disabled ? undefined : activeId}
      autoComplete="off" placeholder={open ? "Search evaluators or categories" : "Choose a criterion"}
      value={open ? query : selected?.name ?? ""} disabled={disabled}
      onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={close}
      onChange={event => { setQuery(event.target.value); setActive(""); if (selectedId) onSelect(""); setOpen(true); }}
      onKeyDown={handleKey} />
    <div className="criterion-picker-menu" hidden={!open || disabled}>
      <ul id={treeId} role="tree" aria-label="Supported criteria by category">
        {groups.map(group => <li role="treeitem" key={group.name} id={`${treeId}-${groupKey(group.name)}`}
          aria-expanded={isExpanded(group.name)} aria-label={`${group.name}, ${group.children.length} criteria`}
          data-active={active === groupKey(group.name)}>
          <div className="criterion-group" onMouseDown={event => event.preventDefault()}
            onClick={() => { toggle(group.name); setActive(groupKey(group.name)); }}>
            <span aria-hidden="true">{isExpanded(group.name) ? "▾" : "▸"}</span> {group.name} <small>({group.children.length})</small>
          </div>
          {isExpanded(group.name) && <ul role="group">
            {group.children.map(option => <li role="treeitem" key={option.id} id={`${treeId}-${option.id}`}
              aria-selected={selectedId === option.id} data-active={active === option.id}
              onMouseDown={event => event.preventDefault()} onClick={event => { event.stopPropagation(); select(option.id); }}>
              {option.name}<small>{option.id}</small>
            </li>)}
          </ul>}
        </li>)}
      </ul>
      {groups.length === 0 && <p role="status">No matching criteria.</p>}
    </div>
  </div>;
}
