import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactElement,
} from "react";
import Hero from "./components/Hero";
import { List } from "./components/List";
import { Logo } from "./components/Logo";
import { v4 as uuidv4 } from "uuid";
import { isTaskArray, type Task } from "./types";

const STORAGE_KEY = "items";

interface StoredState {
  items: Task[];
  canPersist: boolean;
  warning: string | null;
}

const loadStoredItems = (): StoredState => {
  let storedItems: string | null;

  try {
    storedItems = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return {
      items: [],
      canPersist: false,
      warning:
        "Saved tasks could not be accessed. Existing browser data has not been changed, and changes made in this tab will not be saved.",
    };
  }

  if (storedItems === null) {
    return { items: [], canPersist: true, warning: null };
  }

  try {
    const parsedItems: unknown = JSON.parse(storedItems);

    if (!isTaskArray(parsedItems)) {
      throw new TypeError("Stored tasks must be an array of task records");
    }

    return { items: parsedItems, canPersist: true, warning: null };
  } catch {
    return {
      items: [],
      canPersist: false,
      warning:
        "Saved tasks could not be loaded because the stored data is invalid. The original localStorage value has been left unchanged, and changes made in this tab will not be saved.",
    };
  }
};

const App = (): ReactElement => {
  const [text, setText] = useState("");
  const [storedState] = useState(loadStoredItems);
  const [items, setItems] = useState(() => storedState.items);
  const [storageWarning, setStorageWarning] = useState(storedState.warning);
  const itemsChanged = useRef(false);
  const submissionPending = useRef(false);

  const updateItems = (updater: (currentItems: Task[]) => Task[]): void => {
    itemsChanged.current = true;
    setItems(updater);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const title = text.trim();

    if (!title || submissionPending.current) {
      return;
    }

    submissionPending.current = true;
    const newItem: Task = {
      id: uuidv4(),
      checked: false,
      title,
    };
    updateItems((currentItems) => [newItem, ...currentItems]);
    setText("");
  };

  const handleTextChange = (event: ChangeEvent<HTMLInputElement>): void => {
    setText(event.target.value);
  };

  const deleteItem = (id: string): void => {
    updateItems((currentItems) =>
      currentItems.filter((item) => item.id !== id)
    );
  };

  const checkedItem = (id: string): void => {
    updateItems((currentItems) =>
      currentItems.map((item) =>
        item.id === id ? { ...item, checked: !item.checked } : item
      )
    );
  };

  const clearItems = (): void => {
    if (window.confirm("Clear all tasks? This cannot be undone.")) {
      updateItems(() => []);
    }
  };

  useEffect(() => {
    submissionPending.current = false;
  }, [text]);

  useEffect(() => {
    if (!itemsChanged.current) {
      return;
    }

    if (!storedState.canPersist) {
      return;
    }

    itemsChanged.current = false;

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      setStorageWarning(null);
    } catch {
      setStorageWarning(
        "Your changes could not be saved to this browser. They are available only until this page is closed or reloaded."
      );
    }
  }, [items, storedState.canPersist]);

  return (
    <>
      <main>
        <Logo />
        <Hero />
        {storageWarning && (
          <p
            role="alert"
            className="mx-5 mt-6 rounded-lg bg-red-900 p-3 text-sm text-white sm:mx-auto sm:max-w-xl"
          >
            {storageWarning}
          </p>
        )}
        <form
          aria-label="Add task form"
          className="flex items-center justify-center mt-10"
          onSubmit={handleSubmit}
        >
          <label htmlFor="new-task" className="sr-only">
            Add a task
          </label>
          <input
            id="new-task"
            type="text"
            name="text"
            placeholder="Enter your tasks"
            className="py-2 px-5 rounded-lg bg-gray-700 text-white tracking-wide"
            autoComplete="off"
            value={text}
            onChange={handleTextChange}
          />
        </form>

        <List
          items={items}
          deleteItem={deleteItem}
          checkedItem={checkedItem}
          clearItems={clearItems}
        />
      </main>
    </>
  );
};

export default App;
