"use client";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../ui/collapsible";
import { cn } from "../../lib/utils";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import { ChevronRightIcon, WrenchIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { isValidElement } from "react";

import { CodeBlock } from "./code-block";

export type ToolProps = ComponentProps<typeof Collapsible>;

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible
    className={cn("group/tool not-prose w-full min-w-0", className)}
    {...props}
  />
);

export type ToolPart = ToolUIPart | DynamicToolUIPart;
export type ToolDisplayState = ToolPart["state"] | "interrupted";

export type ToolHeaderProps = {
  title?: string;
  icon?: ReactNode;
  badge?: ReactNode;
  meta?: ReactNode;
  className?: string;
} & (
  | { type: ToolUIPart["type"]; state: ToolDisplayState; toolName?: never }
  | {
      type: DynamicToolUIPart["type"];
      state: ToolDisplayState;
      toolName: string;
    }
);

// Only states worth reading are labelled; a completed call stays a plain line.
const statusLabels: Partial<Record<ToolDisplayState, string>> = {
  "approval-requested": "Awaiting approval",
  "input-available": "Running",
  "output-denied": "Denied",
  "output-error": "Failed",
  interrupted: "Interrupted",
};

export const getStatusLabel = (status: ToolDisplayState) => {
  const label = statusLabels[status];
  if (!label) return null;
  return (
    <span
      className={cn(
        "shrink-0 text-sm",
        status === "output-error" || status === "output-denied"
          ? "text-destructive"
          : "text-muted-foreground",
        status === "input-available" &&
          "animate-pulse motion-reduce:animate-none"
      )}
    >
      {label}
    </span>
  );
};

export const ToolHeader = ({
  className,
  title,
  icon,
  badge,
  meta,
  type,
  state,
  toolName,
  ...props
}: ToolHeaderProps) => {
  const derivedName =
    type === "dynamic-tool" ? toolName : type.split("-").slice(1).join("-");

  return (
    <CollapsibleTrigger
      className={cn(
        "flex min-h-6 w-full min-w-0 items-center gap-1.5 py-0.5 text-left text-sm text-muted-foreground transition-colors hover:text-foreground",
        className
      )}
      {...props}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        {icon ?? <WrenchIcon aria-hidden="true" className="size-3.5" />}
      </span>
      <span className="min-w-0 truncate">{title ?? derivedName}</span>
      {badge}
      {getStatusLabel(state)}
      {meta}
      <ChevronRightIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 transition-transform motion-reduce:transition-none group-data-[state=open]/tool:rotate-90"
      />
    </CollapsibleTrigger>
  );
};

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      "mt-1.5 mb-1 ml-2 space-y-2 border-l-2 border-border-subtle pl-3 text-popover-foreground outline-none",
      className
    )}
    {...props}
  />
);

export type ToolInputProps = ComponentProps<"div"> & {
  input: ToolPart["input"];
};

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => (
  <div className={cn("space-y-1.5 overflow-hidden", className)} {...props}>
    <h4 className="font-medium text-muted-foreground text-xs">
      Parameters
    </h4>
    <div className="rounded-md bg-muted/50">
      <CodeBlock code={JSON.stringify(input, null, 2)} language="json" />
    </div>
  </div>
);

export type ToolOutputProps = ComponentProps<"div"> & {
  output: ToolPart["output"];
  errorText: ToolPart["errorText"];
};

export const ToolOutput = ({
  className,
  output,
  errorText,
  ...props
}: ToolOutputProps) => {
  if (!(output || errorText)) {
    return null;
  }

  let Output = <div>{output as ReactNode}</div>;

  if (typeof output === "object" && !isValidElement(output)) {
    Output = (
      <CodeBlock code={JSON.stringify(output, null, 2)} language="json" />
    );
  } else if (typeof output === "string") {
    const trimmed = output.trim();
    const isJson =
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"));
    Output = (
      <CodeBlock
        code={output}
        language={isJson ? "json" : "log"}
        className="max-h-72 overflow-auto text-xs"
      />
    );
  }

  return (
    <div className={cn("space-y-1.5", className)} {...props}>
      <h4 className="font-medium text-muted-foreground text-xs">
        {errorText ? "Failure output" : "Result"}
      </h4>
      <div
        className={cn(
          "overflow-x-auto rounded-md text-xs [&_table]:w-full",
          errorText
            ? "border border-destructive/30 bg-destructive/10 p-2.5 text-destructive"
            : "bg-muted/50 text-foreground"
        )}
      >
        {errorText && <div className="mb-1.5 font-medium">{errorText}</div>}
        {output ? Output : null}
      </div>
    </div>
  );
};
