import { useEffect, useRef, useState } from "react";
import Hero from "./components/Hero";
import { List } from "./components/List";
import { Logo } from "./components/Logo";
import { v4 as uuidv4 } from "uuid";

const STORAGE_KEY = "items";

const loadStoredItems = () => {
  let storedItems;

  try {
    storedItems = window.localStorage.getItem(STORAGE_KEY);
  } catch (error) {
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
    const parsedItems = JSON.parse(storedItems);

    if (!Array.isArray(parsedItems)) {
      throw new TypeError("Stored tasks must be an array");
    }

    return { items: parsedItems, canPersist: true, warning: null };
  } catch (error) {
    return {
      items: [],
      canPersist: false,
      warning:
        "Saved tasks could not be loaded because the stored data is invalid. The original localStorage value has been left unchanged, and changes made in this tab will not be saved.",
    };
  }
};

const App = () => {
  const [text, setText] = useState("");
  const [storedState] = useState(loadStoredItems);
  const [items, setItems] = useState(() => storedState.items);
  const [storageWarning, setStorageWarning] = useState(storedState.warning);
  const skipInitialWrite = useRef(true);
  const submissionPending = useRef(false);

  const handleSubmit = (e) => {
    e.preventDefault();
    const title = text.trim();

    if (!title || submissionPending.current) {
      return;
    }

    submissionPending.current = true;
    const newItems = {
      id: uuidv4(),
      checked: false,
      title,
    };
    setItems((currentItems) => [newItems, ...currentItems]);
    setText("");
  };

  const deleteItem = (id) => {
    setItems((currentItems) =>
      currentItems.filter((item) => item.id !== id)
    );
  };

  const checkedItem = (id) => {
    setItems((currentItems) =>
      currentItems.map((item) =>
        item.id === id ? { ...item, checked: !item.checked } : item
      )
    );
  };

  const clearItems = () => {
    if (window.confirm("Clear all tasks? This cannot be undone.")) {
      setItems(() => []);
    }
  };

  useEffect(() => {
    submissionPending.current = false;
  }, [text]);

  useEffect(() => {
    if (skipInitialWrite.current) {
      skipInitialWrite.current = false;
      return;
    }

    if (!storedState.canPersist) {
      return;
    }

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      setStorageWarning(null);
    } catch (error) {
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
            onChange={(e) => setText(e.target.value)}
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
