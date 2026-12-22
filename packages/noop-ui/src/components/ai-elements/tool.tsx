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
    className={cn("ucu:group/tool not-prose ucu:w-full ucu:min-w-0", className)}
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
        "ucu:shrink-0 ucu:text-sm",
        status === "output-error" || status === "output-denied"
          ? "ucu:text-destructive"
          : "ucu:text-muted-foreground",
        status === "input-available" &&
          "ucu:animate-pulse ucu:motion-reduce:animate-none"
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
        "ucu:flex ucu:min-h-6 ucu:w-full ucu:min-w-0 ucu:items-center ucu:gap-1.5 ucu:py-0.5 ucu:text-left ucu:text-sm ucu:text-muted-foreground ucu:transition-colors ucu:hover:text-foreground",
        className
      )}
      {...props}
    >
      <span className="ucu:flex ucu:size-4 ucu:shrink-0 ucu:items-center ucu:justify-center">
        {icon ?? <WrenchIcon aria-hidden="true" className="ucu:size-3.5" />}
      </span>
      <span className="ucu:min-w-0 ucu:truncate">{title ?? derivedName}</span>
      {badge}
      {getStatusLabel(state)}
      {meta}
      <ChevronRightIcon
        aria-hidden="true"
        className="ucu:size-3.5 ucu:shrink-0 ucu:transition-transform ucu:motion-reduce:transition-none ucu:group-data-[state=open]/tool:rotate-90"
      />
    </CollapsibleTrigger>
  );
};

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      "ucu:mt-1.5 ucu:mb-1 ucu:ml-2 ucu:space-y-2 ucu:border-l-2 ucu:border-border-subtle ucu:pl-3 ucu:text-popover-foreground ucu:outline-none",
      className
    )}
    {...props}
  />
);

export type ToolInputProps = ComponentProps<"div"> & {
  input: ToolPart["input"];
};

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => (
  <div className={cn("ucu:space-y-1.5 ucu:overflow-hidden", className)} {...props}>
    <h4 className="ucu:font-medium ucu:text-muted-foreground ucu:text-xs">
      Parameters
    </h4>
    <div className="ucu:rounded-md ucu:bg-muted/50">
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
        className="ucu:max-h-72 ucu:overflow-auto ucu:text-xs"
      />
    );
  }

  return (
    <div className={cn("ucu:space-y-1.5", className)} {...props}>
      <h4 className="ucu:font-medium ucu:text-muted-foreground ucu:text-xs">
        {errorText ? "Failure output" : "Result"}
      </h4>
      <div
        className={cn(
          "ucu:overflow-x-auto ucu:rounded-md ucu:text-xs ucu:[&_table]:w-full",
          errorText
            ? "ucu:border ucu:border-destructive/30 ucu:bg-destructive/10 ucu:p-2.5 ucu:text-destructive"
            : "ucu:bg-muted/50 ucu:text-foreground"
        )}
      >
        {errorText && <div className="ucu:mb-1.5 ucu:font-medium">{errorText}</div>}
        {output ? Output : null}
      </div>
    </div>
  );
};
