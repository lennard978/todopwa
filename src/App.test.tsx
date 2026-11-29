import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import type { Mock, MockInstance } from "vitest";
import App from "./App";
import { isTaskArray, type Task } from "./types";

const mockedUuid = vi.hoisted(() => vi.fn<() => string>());
vi.mock("uuid", () => ({
  v4: mockedUuid,
}));

const activeTask: Task = {
  id: "active-id",
  checked: false,
  title: "Active task",
};
const completedTask: Task = {
  id: "completed-id",
  checked: true,
  title: "Completed task",
};
const existingTasks: Task[] = [activeTask, completedTask];

interface StorageMock extends Storage {
  clear: Mock<Storage["clear"]>;
  getItem: Mock<Storage["getItem"]>;
  key: Mock<Storage["key"]>;
  removeItem: Mock<Storage["removeItem"]>;
  setItem: Mock<Storage["setItem"]>;
}

const createStorageMock = (): StorageMock => {
  let values: Record<string, string> = {};

  return {
    getItem: vi.fn((key: string) =>
      Object.prototype.hasOwnProperty.call(values, key)
        ? (values[key] ?? null)
        : null
    ),
    setItem: vi.fn((key: string, value: string) => {
      values[key] = String(value);
    }),
    removeItem: vi.fn((key: string) => {
      Reflect.deleteProperty(values, key);
    }),
    clear: vi.fn(() => {
      values = {};
    }),
    key: vi.fn((index: number) => Object.keys(values)[index] ?? null),
    get length() {
      return Object.keys(values).length;
    },
  };
};

let storage: StorageMock;
let confirmClear: MockInstance<typeof window.confirm>;

const seedTasks = (tasks: Task[]): void => {
  storage.setItem("items", JSON.stringify(tasks));
};

const getTaskInput = (): HTMLInputElement =>
  screen.getByRole("textbox", { name: /add a task/i });

const submitTask = (title: string): void => {
  const input = getTaskInput();
  fireEvent.change(input, { target: { value: title } });
  fireEvent.submit(screen.getByRole("form", { name: /add task form/i }));
};

const readStoredTasks = (): Task[] => {
  const storedValue = storage.getItem("items");

  if (storedValue === null) {
    throw new Error("Expected the task storage value to exist.");
  }

  const parsedValue: unknown = JSON.parse(storedValue);

  if (!isTaskArray(parsedValue)) {
    throw new TypeError("Expected stored tasks to match the task schema.");
  }

  return parsedValue;
};

beforeEach(() => {
  storage = createStorageMock();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: storage,
  });
  mockedUuid.mockReset();
  confirmClear = vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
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

  test("does not write stored tasks when Strict Mode replays mount effects", () => {
    seedTasks(existingTasks);
    storage.setItem.mockClear();

    render(
      <StrictMode>
        <App />
      </StrictMode>
    );

    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("creates a trimmed task with the existing schema", () => {
    mockedUuid.mockReturnValueOnce("new-id");
    render(<App />);

    submitTask("  New task  ");

    expect(screen.getByText("New task")).toBeInTheDocument();
    expect(readStoredTasks()).toEqual([
      { id: "new-id", checked: false, title: "New task" },
    ]);
  });

  test("completes and reopens a task while preserving its ID", async () => {
    seedTasks([activeTask]);
    render(<App />);

    const checkbox = screen.getByRole("checkbox", { name: "Active task" });
    await act(async () => { checkbox.click(); });
    expect(checkbox).toBeChecked();
    expect(readStoredTasks()[0]).toEqual({
      id: "active-id",
      checked: true,
      title: "Active task",
    });

    await act(async () => { checkbox.click(); });
    expect(checkbox).not.toBeChecked();
    expect(readStoredTasks()[0]?.id).toBe("active-id");
  });

  test("deletes only the selected task", () => {
    seedTasks(existingTasks);
    render(<App />);

    fireEvent.click(
      screen.getByRole("button", { name: "Delete Active task" })
    );

    expect(screen.queryByText("Active task")).not.toBeInTheDocument();
    expect(screen.getByText("Completed task")).toBeInTheDocument();
    expect(readStoredTasks()).toEqual([completedTask]);
  });

  test("requires confirmation before clearing all tasks", () => {
    seedTasks(existingTasks);
    confirmClear.mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(<App />);

    const clearButton = screen.getByRole("button", { name: /clear list/i });
    fireEvent.click(clearButton);
    expect(screen.getByText("Active task")).toBeInTheDocument();
    expect(readStoredTasks()).toEqual(existingTasks);

    fireEvent.click(clearButton);
    expect(screen.queryByText("Active task")).not.toBeInTheDocument();
    expect(screen.queryByText("Completed task")).not.toBeInTheDocument();
    expect(readStoredTasks()).toEqual([]);
    expect(confirmClear).toHaveBeenCalledTimes(2);
  });

  test("persists a created task across an app remount", () => {
    mockedUuid.mockReturnValueOnce("persisted-id");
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
    mockedUuid.mockReturnValueOnce("new-id");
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
    expect(mockedUuid).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("prevents duplicate submissions from the same input event cycle", () => {
    mockedUuid.mockReturnValue("single-id");
    render(<App />);
    const input = getTaskInput();
    fireEvent.change(input, { target: { value: "Only once" } });
    const form = screen.getByRole("form", { name: /add task form/i });

    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(screen.getAllByText("Only once")).toHaveLength(1);
    expect(mockedUuid).toHaveBeenCalledTimes(1);
    expect(readStoredTasks()).toHaveLength(1);
  });

  test("counts only active tasks as items left", async () => {
    seedTasks(existingTasks);
    render(<App />);

    expect(screen.getByText("1 item left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Active task" }));
    expect(await screen.findByText("0 items left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Completed task" }));
    expect(await screen.findByText("1 item left")).toBeInTheDocument();
  });
});

describe("storage recovery", () => {
  test("preserves malformed JSON and warns that it cannot be loaded or saved", async () => {
    const malformedValue = '{"id":';
    storage.setItem("items", malformedValue);
    mockedUuid.mockReturnValueOnce("memory-only-id");
    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /stored data is invalid/i
    );
    submitTask("Memory only task");

    expect(await screen.findByText("Memory only task")).toBeInTheDocument();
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

  test("preserves arrays containing invalid task records", () => {
    const invalidArrayValue = JSON.stringify([
      { id: "invalid-id", checked: "false", title: "Invalid task" },
    ]);
    storage.setItem("items", invalidArrayValue);

    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /stored data is invalid/i
    );
    expect(storage.getItem("items")).toBe(invalidArrayValue);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  test("blocks editing when storage authority cannot be read", async () => {
    storage.getItem.mockImplementation(() => {
      throw new Error("Storage access denied");
    });
    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /could not be accessed/i
    );
    expect(
      await screen.findByRole("heading", { name: "Storage recovery required" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /add a task/i })).not.toBeInTheDocument();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test("handles localStorage write exceptions and keeps the task in memory", async () => {
    mockedUuid.mockReturnValueOnce("unsaved-id");
    storage.setItem.mockImplementation(() => {
      throw new Error("Storage quota exceeded");
    });
    render(<App />);

    submitTask("Unsaved task");

    expect(await screen.findByText("Unsaved task")).toBeInTheDocument();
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
