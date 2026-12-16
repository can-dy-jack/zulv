import { Component, type ErrorInfo, type ReactNode } from "react";
import { recordGlobalError } from "./crash.ts";

export interface BoundaryState {
  readonly error: unknown;
  readonly componentStack: string | null;
  /** 点"重试"后清掉错误、重新渲染子树。 */
  readonly reset: () => void;
}

interface ErrorBoundaryProps {
  readonly children: ReactNode;
  readonly fallback: (state: BoundaryState) => ReactNode;
  /** 这些值变了(换了标签页、换了线程)就自动复位,不用用户点重试。 */
  readonly resetKeys?: ReadonlyArray<unknown>;
}

interface Internal {
  readonly failed: boolean;
  readonly error: unknown;
  readonly componentStack: string | null;
}

const OK: Internal = { failed: false, error: null, componentStack: null };

const changed = (a: ReadonlyArray<unknown> = [], b: ReadonlyArray<unknown> = []) =>
  a.length !== b.length || a.some((value, index) => !Object.is(value, b[index]));

/**
 * React 错误边界:子树渲染时抛错就换成 `fallback`,而不是整页白屏(或只剩一行报错文字)。
 * 错误同时记进"最近的错误"(复制详情时带上)并照常 `console.error`,开发者工具里还能看到。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, Internal> {
  override state: Internal = OK;

  static getDerivedStateFromError(error: unknown): Internal {
    return { failed: true, error, componentStack: null };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    recordGlobalError(error);
    console.error(error);
    this.setState({ componentStack: info.componentStack ?? null });
  }

  override componentDidUpdate(previous: ErrorBoundaryProps): void {
    if (this.state.failed && changed(previous.resetKeys, this.props.resetKeys)) this.reset();
  }

  private readonly reset = () => this.setState(OK);

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback({
      error: this.state.error,
      componentStack: this.state.componentStack,
      reset: this.reset,
    });
  }
}
