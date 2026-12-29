import { Component, type ReactNode } from "react";

/** Keeps a problem in one part from taking the whole app down. */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export const BrokenBoard = () => (
  <div className="screen" data-screen="broken">
    <div>
      <h1>This whiteboard can't be opened</h1>
      <p>Its file is missing or damaged. Nothing was changed.</p>
    </div>
  </div>
);
