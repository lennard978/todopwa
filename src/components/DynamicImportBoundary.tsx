import { Component, type ReactNode } from "react";

interface DynamicImportBoundaryProps {
  children: ReactNode;
  onError?: (error: Error) => void;
  fallback?: string;
}

interface DynamicImportBoundaryState {
  failed: boolean;
}

export class DynamicImportBoundary extends Component<
  DynamicImportBoundaryProps,
  DynamicImportBoundaryState
> {
  state: DynamicImportBoundaryState = { failed: false };

  static getDerivedStateFromError(): DynamicImportBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    this.props.onError?.(error);
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <p
          role="alert"
          className="notice notice-error"
        >
          {this.props.fallback ?? "Storage controls could not be loaded. No storage mode was activated. Reload before retrying."}
        </p>
      );
    }
    return this.props.children;
  }
}
