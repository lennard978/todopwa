import { act, fireEvent, render, screen } from "@testing-library/react";
import App from "./App";
import { v4 as uuidv4 } from "uuid";

jest.mock("uuid", () => ({
  v4: jest.fn(),
}));

const existingTasks = [
  { id: "active-id", checked: false, title: "Active task" },
  { id: "completed-id", checked: true, title: "Completed task" },
];

const createStorageMock = () => {
  let values = {};

  return {
    getItem: jest.fn((key) =>
      Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null
    ),
    setItem: jest.fn((key, value) => {
      values[key] = String(value);
    }),
    removeItem: jest.fn((key) => {
      delete values[key];
    }),
    clear: jest.fn(() => {
      values = {};
    }),
    key: jest.fn((index) => Object.keys(values)[index] ?? null),
    get length() {
      return Object.keys(values).length;
    },
  };
};

let storage;
let confirmClear;

const seedTasks = (tasks) => {
  storage.setItem("items", JSON.stringify(tasks));
};

const getTaskInput = () =>
  screen.getByRole("textbox", { name: /add a task/i });

const submitTask = (title) => {
  const input = getTaskInput();
  fireEvent.change(input, { target: { value: title } });
  fireEvent.submit(screen.getByRole("form", { name: /add task form/i }));
};

beforeEach(() => {
  storage = createStorageMock();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: storage,
  });
  uuidv4.mockReset();
  confirmClear = jest.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("task behavior", () => {
  test("renders an empty list when storage is empty", () => {
    render(<App />);

    expect(screen.queryByText(/items? left/i)).not.toBeInTheDocument();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("loads existing valid tasks without changing their IDs or completion values", () => {
    seedTasks(existingTasks);
    const originalValue = storage.getItem("items");
    storage.setItem.mockClear();

    render(<App />);

    expect(
      screen.getByRole("checkbox", { name: "Active task" })
    ).not.toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: "Completed task" })
    ).toBeChecked();
    expect(storage.getItem("items")).toBe(originalValue);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("creates a trimmed task with the existing schema", () => {
    uuidv4.mockReturnValueOnce("new-id");
    render(<App />);

    submitTask("  New task  ");

    expect(screen.getByText("New task")).toBeInTheDocument();
    expect(JSON.parse(storage.getItem("items"))).toEqual([
      { id: "new-id", checked: false, title: "New task" },
    ]);
  });

  test("completes and reopens a task while preserving its ID", () => {
    seedTasks([existingTasks[0]]);
    render(<App />);

    const checkbox = screen.getByRole("checkbox", { name: "Active task" });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    expect(JSON.parse(storage.getItem("items"))[0]).toEqual({
      id: "active-id",
      checked: true,
      title: "Active task",
    });

    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
    expect(JSON.parse(storage.getItem("items"))[0].id).toBe("active-id");
  });

  test("deletes only the selected task", () => {
    seedTasks(existingTasks);
    render(<App />);

    fireEvent.click(
      screen.getByRole("button", { name: "Delete Active task" })
    );

    expect(screen.queryByText("Active task")).not.toBeInTheDocument();
    expect(screen.getByText("Completed task")).toBeInTheDocument();
    expect(JSON.parse(storage.getItem("items"))).toEqual([existingTasks[1]]);
  });

  test("requires confirmation before clearing all tasks", () => {
    seedTasks(existingTasks);
    confirmClear.mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<App />);

    const clearButton = screen.getByRole("button", { name: /clear list/i });
    fireEvent.click(clearButton);
    expect(screen.getByText("Active task")).toBeInTheDocument();
    expect(JSON.parse(storage.getItem("items"))).toEqual(existingTasks);

    fireEvent.click(clearButton);
    expect(screen.queryByText("Active task")).not.toBeInTheDocument();
    expect(screen.queryByText("Completed task")).not.toBeInTheDocument();
    expect(JSON.parse(storage.getItem("items"))).toEqual([]);
    expect(confirmClear).toHaveBeenCalledTimes(2);
  });

  test("persists a created task across an app remount", () => {
    uuidv4.mockReturnValueOnce("persisted-id");
    const { unmount } = render(<App />);
    submitTask("Persisted task");
    unmount();

    render(<App />);

    expect(screen.getByText("Persisted task")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Persisted task" })).toBe(
      screen.getByLabelText("Persisted task")
    );
  });

  test("keeps existing order and prepends newly created tasks", () => {
    seedTasks(existingTasks);
    uuidv4.mockReturnValueOnce("new-id");
    render(<App />);

    submitTask("Newest task");

    expect(screen.getAllByRole("checkbox")).toEqual([
      screen.getByRole("checkbox", { name: "Newest task" }),
      screen.getByRole("checkbox", { name: "Active task" }),
      screen.getByRole("checkbox", { name: "Completed task" }),
    ]);
  });

  test("rejects empty and whitespace-only tasks", () => {
    render(<App />);

    submitTask("   \t  ");

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(uuidv4).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("prevents duplicate submissions from the same input event cycle", () => {
    uuidv4.mockReturnValue("single-id");
    render(<App />);
    const input = getTaskInput();
    fireEvent.change(input, { target: { value: "Only once" } });
    const form = screen.getByRole("form", { name: /add task form/i });

    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(screen.getAllByText("Only once")).toHaveLength(1);
    expect(uuidv4).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.getItem("items"))).toHaveLength(1);
  });

  test("counts only active tasks as items left", () => {
    seedTasks(existingTasks);
    render(<App />);

    expect(screen.getByText("1 item left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Active task" }));
    expect(screen.getByText("0 items left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Completed task" }));
    expect(screen.getByText("1 item left")).toBeInTheDocument();
  });
});

describe("storage recovery", () => {
  test("preserves malformed JSON and warns that it cannot be loaded or saved", () => {
    const malformedValue = '{"id":';
    storage.setItem("items", malformedValue);
    uuidv4.mockReturnValueOnce("memory-only-id");
    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /stored data is invalid/i
    );
    submitTask("Memory only task");

    expect(screen.getByText("Memory only task")).toBeInTheDocument();
    expect(storage.getItem("items")).toBe(malformedValue);
  });

  test("preserves valid non-array JSON and reports it as invalid", () => {
    const nonArrayValue = JSON.stringify({ tasks: existingTasks });
    storage.setItem("items", nonArrayValue);
    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /stored data is invalid/i
    );
    expect(storage.getItem("items")).toBe(nonArrayValue);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  test("handles localStorage read exceptions without attempting a write", () => {
    storage.getItem.mockImplementation(() => {
      throw new Error("Storage access denied");
    });
    uuidv4.mockReturnValueOnce("memory-only-id");
    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /could not be accessed/i
    );
    submitTask("Memory only task");

    expect(screen.getByText("Memory only task")).toBeInTheDocument();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("handles localStorage write exceptions and keeps the task in memory", () => {
    uuidv4.mockReturnValueOnce("unsaved-id");
    storage.setItem.mockImplementation(() => {
      throw new Error("Storage quota exceeded");
    });
    render(<App />);

    submitTask("Unsaved task");

    expect(screen.getByText("Unsaved task")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /could not be saved/i
    );
  });
});

describe("accessibility structure", () => {
  test("labels the task input, checkboxes, and delete buttons", () => {
    seedTasks(existingTasks);
    render(<App />);

    expect(getTaskInput()).toHaveAttribute("placeholder", "Enter your tasks");
    expect(
      screen.getByRole("checkbox", { name: "Active task" })
    ).toHaveAttribute("id", "task-active-id");
    expect(
      screen.getByRole("button", { name: "Delete Active task" })
    ).toBeInTheDocument();
  });

  test("uses valid list children and hides the decorative background", () => {
    seedTasks(existingTasks);
    render(<App />);

    expect(screen.getAllByRole("list")).toHaveLength(1);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    const background = screen.getByAltText("");
    expect(background).toHaveAttribute("alt", "");
    expect(background).toHaveAttribute("aria-hidden", "true");
  });
});
