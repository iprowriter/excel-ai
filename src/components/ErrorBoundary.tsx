import { Component, type ReactNode } from "react";

interface State {
  error: Error | null;
}

/** Last line of defence: a rendering bug shows a way out instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <section className="empty" role="alert">
        <div className="dropzone">
          <h1 className="dropzone__title">Something went wrong on this page</h1>
          <p className="dropzone__text">{this.state.error.message}</p>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              sessionStorage.clear();
              window.location.reload();
            }}
          >
            Start over
          </button>
        </div>
      </section>
    );
  }
}
