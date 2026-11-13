import { ZodError } from "zod";

export type StorageErrorCode =
  | "conflict"
  | "constraint"
  | "integrity"
  | "not-found"
  | "open-failed"
  | "quota-exceeded"
  | "transaction-failed"
  | "validation-failed"
  | "write-failed";

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  override readonly cause: unknown;

  constructor(code: StorageErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = "StorageError";
    this.code = code;
    this.cause = cause;
  }
}

export class StorageValidationError extends StorageError {
  readonly issues: ZodError["issues"];

  constructor(error: ZodError) {
    super("validation-failed", "Stored entity validation failed.", error);
    this.name = "StorageValidationError";
    this.issues = error.issues;
  }
}

export class StorageConflictError extends StorageError {
  readonly entityId: string;
  readonly expectedRevision: number;
  readonly actualRevision: number;

  constructor(entityId: string, expectedRevision: number, actualRevision: number) {
    super(
      "conflict",
      `Entity ${entityId} has revision ${actualRevision}; expected ${expectedRevision}.`
    );
    this.name = "StorageConflictError";
    this.entityId = entityId;
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class StorageNotFoundError extends StorageError {
  readonly entityId: string;

  constructor(entityId: string) {
    super("not-found", `Entity ${entityId} was not found.`);
    this.name = "StorageNotFoundError";
    this.entityId = entityId;
  }
}

export class StorageIntegrityError extends StorageError {
  readonly entityId: string;

  constructor(entityId: string, message: string) {
    super("integrity", message);
    this.name = "StorageIntegrityError";
    this.entityId = entityId;
  }
}

export class StorageOpenError extends StorageError {
  constructor(cause: unknown) {
    super("open-failed", "The local database could not be opened.", cause);
    this.name = "StorageOpenError";
  }
}

export function toStorageError(error: unknown): StorageError {
  if (error instanceof StorageError) {
    return error;
  }

  if (error instanceof ZodError) {
    return new StorageValidationError(error);
  }

  const errorName =
    typeof error === "object" && error !== null && "name" in error
      ? String(error.name)
      : "";

  if (errorName === "ConstraintError") {
    return new StorageError(
      "constraint",
      "A local database uniqueness constraint was violated.",
      error
    );
  }

  if (errorName === "QuotaExceededError") {
    return new StorageError(
      "quota-exceeded",
      "The local database does not have enough storage space.",
      error
    );
  }

  if (errorName === "AbortError") {
    return new StorageError(
      "transaction-failed",
      "The local database transaction was aborted.",
      error
    );
  }

  return new StorageError("write-failed", "The local database write failed.", error);
}
