import { Fragment, type ReactElement } from "react";
import type { Task } from "../types";
import { dateStatus, localCalendarDate, priorityLabels, type TaskDetails } from "../task-details";
import type { Subtask } from "../data/models";
import { SubtaskPreview } from "./Subtasks";

interface ListProps {
  items: Task[];
  details?: ReadonlyMap<string, TaskDetails> | undefined;
  subtasks?: ReadonlyMap<string, Subtask[]> | undefined;
  hasTasks?: boolean;
  showClear?: boolean;
  groupLabels?: ReadonlyMap<string, string> | undefined;
  contexts?: ReadonlyMap<string, string> | undefined;
  occurrences?: ReadonlyMap<string, unknown> | undefined;
  day?: string;
  emptyMessage?: string | undefined;
  moveTask?: ((index: number, direction: -1 | 1) => void) | undefined;
  deleteItem: (id: string) => void;
  editItem: (item: Task) => void;
  checkedItem: (id: string) => void;
  clearItems: () => void;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

function CardDetails({ details, completed, today }: { details: TaskDetails; completed: boolean; today: string }) {
  const { notes, priority, dueDate, tags } = details;
  const status = dateStatus(dueDate, completed, today);
  return <>
    {notes && <p className="task-description">{notes}</p>}
    {(priority > 0 || dueDate || tags.length > 0) && <ul className="task-chips" aria-label="Task details">
      {priority > 0 && <li className="task-priority">{priorityLabels[priority]} priority</li>}
      {dueDate && <li className={status ? "task-deadline" : undefined}>
        {status || "Due"} · <time dateTime={dueDate}>{dateFormat.format(new Date(`${dueDate}T00:00:00.000Z`))}</time>
      </li>}
      {tags.map((tag) => <li key={tag.id} className="task-tag"><span className="sr-only">Tag: </span>{tag.name}</li>)}
    </ul>}
  </>;
}

export const List = ({ items, details, subtasks, hasTasks = false, showClear = true, groupLabels, contexts, day,
  emptyMessage, moveTask, deleteItem, editItem, checkedItem, clearItems, occurrences }: ListProps): ReactElement => {
  const remainingItems = items.filter((item) => !item.checked).length;
  const completedItems = items.length - remainingItems;
  const today = day ?? localCalendarDate(new Date());

  if (items.length === 0) {
    return (
      <section className="empty-state" aria-labelledby="empty-title">
        <span className="empty-icon" aria-hidden="true">✓</span>
        <h2 id="empty-title">{hasTasks ? "No matching tasks" : "Your day is clear"}</h2>
        <p>{hasTasks ? "Try another search or clear your filters." : emptyMessage ?? "Add a task above and give your next step a place to land."}</p>
      </section>
    );
  }

  return (
    <section className="task-section" aria-labelledby="task-list-title">
      <div className="section-heading">
        <div><p className="eyebrow">Focus list</p><h2 id="task-list-title">Tasks</h2></div>
        <p aria-live="polite"><strong>{remainingItems}</strong> active · {completedItems} completed</p>
      </div>
      <ul className="task-list">
        {items.map((item, index) => {
          const metadata = details?.get(item.id);
          const children = subtasks?.get(item.id);
          const occurrence = occurrences?.has(item.id);
          const name = occurrence && metadata?.dueDate ? `${item.title}, occurrence ${metadata.dueDate}` : item.title;
          const label = groupLabels?.get(item.id);
          const prev = items[index - 1];
          return <Fragment key={item.id}>
          {label && (!prev || groupLabels?.get(prev.id) !== label) && <li className="smart-group"><h3>{label}</h3></li>}
          <li className={`task-row${item.checked ? " is-complete" : ""}`}>
            <input id={`task-${item.id}`} aria-label={name} onChange={() => checkedItem(item.id)} type="checkbox" checked={item.checked} />
            <div className="task-summary">
              <label htmlFor={`task-${item.id}`}><span>{item.title}</span><small aria-hidden="true">{item.checked ? "Completed" : "Open"}</small></label>
              {contexts?.get(item.id) && <p className="task-context">{contexts.get(item.id)}</p>}
              {metadata && <CardDetails details={metadata} completed={item.checked} today={today} />}
              {!!children?.length && <SubtaskPreview items={children} />}
            </div>
            {moveTask && items.length > 1 && <div className="move-controls task-moves">
              <button type="button" className="secondary-button" aria-label={`Move ${item.title} up`} aria-disabled={index === 0}
                onClick={() => { if (index > 0) moveTask(index, -1); }}>↑</button>
              <button type="button" className="secondary-button" aria-label={`Move ${item.title} down`} aria-disabled={index + 1 === items.length}
                onClick={() => { if (index + 1 < items.length) moveTask(index, 1); }}>↓</button>
            </div>}
            <div className="task-actions">
              <button type="button" aria-label={`Edit ${name}`} onClick={() => editItem(item)} className="text-button">Edit</button>
              {(!occurrence || !item.checked) && <button type="button" aria-label={`${occurrence ? "Skip occurrence" : "Delete"} ${name}`}
                onClick={() => deleteItem(item.id)} className="icon-button delete-button"><span aria-hidden="true">×</span></button>}
            </div>
          </li>
          </Fragment>;
        })}
        <li className="task-list-footer">
          <p aria-live="polite">{remainingItems} {remainingItems === 1 ? "item" : "items"} left</p>
          {showClear && <button type="button" className="text-button" onClick={clearItems}>clear list</button>}
        </li>
      </ul>
    </section>
  );
};
