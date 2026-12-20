/**
 * The page slot's own error boundary.
 *
 * A render bug in one page must not take the whole window with it: this sits
 * inside `.page`, so the sidebar and the gateway menu stay usable while the
 * failed page explains itself. Navigating to another page clears the failure
 * (the reset key changes), and the retry action clears it in place.
 */
import { Component, type ErrorInfo, type ReactNode } from "react";
import { errorText } from "../api";
import { Failure } from "../components";
import { useI18n } from "../i18n";

interface Props {
  children: ReactNode;
  /** Changes on every page navigation; a new page starts without the old failure. */
  resetKey: string;
}

interface State {
  error: Error | null;
  resetKey: string;
}

/** The failure itself, with the retry that re-renders the page. */
function PageFailure({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Failure retry={{ label: t("common.try_again"), onClick: onRetry }}>
      {t("error.page_failed", { err: errorText(error) })}
    </Failure>
  );
}

export class PageBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { error: null, resetKey: props.resetKey };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("page crashed", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <PageFailure error={error} onRetry={() => this.setState({ error: null })} />;
  }
}
