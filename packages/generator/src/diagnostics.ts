export interface Diagnostic {
  level: "error" | "warning";
  stage: "syntax" | "openapi" | "compatibility";
  /** e.g. "DUPLICATE_OPERATION_ID" */
  code: string;
  /** Human-readable; says what to change. */
  message: string;
  /** JSON pointer, e.g. "/paths/~1v1~1payments/post" */
  pointer?: string;
  /** For syntax errors. */
  line?: number;
}

export class Diagnostics {
  readonly list: Diagnostic[] = [];

  error(stage: Diagnostic["stage"], code: string, message: string, pointer?: string): void {
    this.add({ level: "error", stage, code, message }, pointer);
  }

  warn(stage: Diagnostic["stage"], code: string, message: string, pointer?: string): void {
    this.add({ level: "warning", stage, code, message }, pointer);
  }

  get hasErrors(): boolean {
    return this.list.some((diagnostic) => diagnostic.level === "error");
  }

  private add(diagnostic: Diagnostic, pointer: string | undefined): void {
    if (pointer !== undefined) diagnostic.pointer = pointer;
    // A shared component can be visited more than once; report each problem once.
    const duplicate = this.list.some(
      (existing) =>
        existing.code === diagnostic.code && existing.pointer === diagnostic.pointer && existing.message === diagnostic.message,
    );
    if (!duplicate) this.list.push(diagnostic);
  }
}

export function formatDiagnostic({ level, stage, code, message, pointer, line }: Diagnostic): string {
  const location = [line === undefined ? "" : `line ${line}`, pointer ?? ""].filter(Boolean).join(" ");
  return `${level} [${stage}] ${code}${location ? ` at ${location}` : ""}: ${message}`;
}
