import { IoClose } from "react-icons/io5";
import type { ReactElement } from "react";
import type { Task } from "../types";

interface ListProps {
  items: Task[];
  deleteItem: (id: string) => void;
  checkedItem: (id: string) => void;
  clearItems: () => void;
}

export const List = ({
  items,
  deleteItem,
  checkedItem,
  clearItems,
}: ListProps): ReactElement => {
  const remainingItems = items.filter((item) => !item.checked).length;

  return (
    <>
      {items.length !== 0 && (
        <article>
          <ul className="bg-gray-700 mx-5 rounded-lg mt-10 sm:max-w-xl sm:mx-auto">
            {items.map((item) => (
              <li
                key={item.id}
                className="todo-list flex items-center px-5 justify-between  border-b border-gray-600"
              >
                <input
                  id={`task-${item.id}`}
                  onChange={() => checkedItem(item.id)}
                  type="checkbox"
                  checked={item.checked}
                />
                <label
                  htmlFor={`task-${item.id}`}
                  style={
                    item.checked ? { textDecoration: "line-through" } : undefined
                  }
                  className="text-white py-3 tracking-wider initial uppercase"
                >
                  {item.title}
                </label>
                <button
                  type="button"
                  aria-label={`Delete ${item.title}`}
                  onClick={() => deleteItem(item.id)}
                  className="text-xl"
                >
                  <IoClose
                    aria-hidden="true"
                    focusable="false"
                    className="text-red-400"
                  />
                </button>
              </li>
            ))}

            <li className="flex items-center justify-between px-5 py-3">
              <p aria-live="polite" className="text-sm text-gray-400">
                {remainingItems} {remainingItems === 1 ? "item" : "items"} left
              </p>
              <button
                type="button"
                className="text-sm text-gray-400"
                onClick={clearItems}
              >
                clear list
              </button>
            </li>
          </ul>
        </article>
      )}
    </>
  );
};
