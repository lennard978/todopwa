import type { ReactElement } from "react";
import type { Task } from "../types";

interface ListProps {
  items: Task[];
  deleteItem: (id: string) => void;
  editItem: (item: Task) => void;
  checkedItem: (id: string) => void;
  clearItems: () => void;
}

export const List = ({ items, deleteItem, editItem, checkedItem, clearItems }: ListProps): ReactElement => {
  const remainingItems = items.filter((item) => !item.checked).length;
  const completedItems = items.length - remainingItems;

  if (items.length === 0) {
    return (
      <section className="empty-state" aria-labelledby="empty-title">
        <span className="empty-icon" aria-hidden="true">✓</span>
        <h2 id="empty-title">Your day is clear</h2>
        <p>Add a task above and give your next step a place to land.</p>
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
        {items.map((item) => (
          <li key={item.id} className={`task-row${item.checked ? " is-complete" : ""}`}>
            <input id={`task-${item.id}`} aria-label={item.title} onChange={() => checkedItem(item.id)} type="checkbox" checked={item.checked} />
            <label htmlFor={`task-${item.id}`}><span>{item.title}</span><small aria-hidden="true">{item.checked ? "Completed" : "Open"}</small></label>
            <div className="task-actions">
              <button type="button" aria-label={`Edit ${item.title}`} onClick={() => editItem(item)} className="text-button">Edit</button>
              <button type="button" aria-label={`Delete ${item.title}`} onClick={() => deleteItem(item.id)} className="icon-button delete-button"><span aria-hidden="true">×</span></button>
            </div>
          </li>
        ))}
        <li className="task-list-footer">
          <p aria-live="polite">{remainingItems} {remainingItems === 1 ? "item" : "items"} left</p>
          <button type="button" className="text-button" onClick={clearItems}>clear list</button>
        </li>
      </ul>
    </section>
  );
};
