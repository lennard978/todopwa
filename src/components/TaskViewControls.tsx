import { useRef } from "react";
import type { Category, Tag } from "../data/models";
import { emptyFilters, filterOptions, hasFilters, legacySorts, sortOptions, sorts, type Filters, type Sort } from "../task-organization";

interface Props {
  query: string;
  onQuery: (value: string) => void;
  filters: Filters;
  onFilters: (value: Filters) => void;
  sort: Sort;
  onSort: (sort: Sort) => void;
  rich: boolean;
  tags: Tag[];
  categories: Category[];
  view?: "completed" | "upcoming" | undefined;
  count: number;
}

export function TaskViewControls({ query, onQuery, filters, onFilters, sort, onSort, rich, tags, categories, view, count }: Props) {
  const searchInput = useRef<HTMLInputElement>(null);
  const filterSummary = useRef<HTMLElement>(null);
  function select(key: keyof typeof filterOptions, label: string) {
    return <label>{label}<select value={filters[key]} onChange={(event) => onFilters({ ...filters, [key]: event.target.value })}>
      {Object.entries(filterOptions[key]).map(([value, text]) => <option value={value} key={value}>{text}</option>)}
    </select></label>;
  }
  return <section className="task-view-controls" aria-label="Organize tasks">
    <div className="task-view-fields">
      <label>Search tasks<input type="search" ref={searchInput} value={query} onChange={(event) => onQuery(event.target.value)} /></label>
      {query && <button type="button" className="secondary-button" onClick={() => { onQuery(""); searchInput.current?.focus(); }}>Clear search</button>}
      <label>Sort tasks<select value={sort} onChange={(event) => onSort(event.target.value as Sort)}>
        {(rich ? sortOptions.filter((value) => (value !== "completed" || view === "completed") &&
          (value !== "manual" || !view)) : legacySorts).map((value) => <option key={value} value={value}>{sorts[value]}</option>)}
      </select></label>
    </div>
    <details>
      <summary ref={filterSummary}>Filters{hasFilters(filters) ? " · Active" : ""}</summary>
      <div className="task-view-fields">
        {select("status", "Status")}
        {rich && <>{select("priority", "Priority filter")}{select("due", "Due date filter")}{select("subtasks", "Subtask filter")}</>}
        {rich && <label>Category filter<select value={filters.category} onChange={(event) => onFilters({ ...filters, category: event.target.value })}>
          <option value="">All categories</option><option value="none">No category</option>
          {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select></label>}
      </div>
      {rich && <fieldset className="task-tag-filters">
        <legend>Tags</legend>
        <button type="button" className="secondary-button" aria-pressed={filters.untagged}
          onClick={() => onFilters({ ...filters, untagged: !filters.untagged, tags: [] })}>Untagged</button>
        {tags.map((tag) => <label key={tag.id}>
          <input type="checkbox" checked={filters.tags.includes(tag.id)} onChange={(event) => onFilters({
            ...filters, untagged: false,
            tags: event.target.checked ? [...filters.tags, tag.id] : filters.tags.filter((id) => id !== tag.id),
          })} /> {tag.name}
        </label>)}
        {tags.length > 1 && <p>Matches any selected tag.</p>}
      </fieldset>}
      {hasFilters(filters) && <button type="button" className="secondary-button"
        onClick={() => { onFilters(emptyFilters); filterSummary.current?.focus(); }}>Clear all filters</button>}
    </details>
    <p className="task-result-count" role="status">{count} {count === 1 ? "task" : "tasks"} shown</p>
    {(query.trim() || hasFilters(filters) || sort !== "manual") &&
      <p className="task-result-count">To move tasks, clear search and filters and choose Manual order.</p>}
  </section>;
}
