"use client";

import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import type { DynamicToolUIPart, ToolUIPart } from "ai";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  MinusCircleIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { isValidElement } from "react";

import { CodeBlock } from "./code-block";

export type ToolProps = ComponentProps<typeof Collapsible>;

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible
    className={cn("group not-prose mb-3 w-full rounded-md border", className)}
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

const statusLabels: Record<ToolDisplayState, string> = {
  "approval-requested": "Awaiting approval",
  "approval-responded": "Responded",
  "input-available": "Running",
  "input-streaming": "Streaming",
  "output-available": "Completed",
  "output-denied": "Denied",
  "output-error": "Failed",
  interrupted: "Interrupted",
};

const statusIcons: Record<ToolDisplayState, ReactNode> = {
  "approval-requested": <ClockIcon aria-hidden="true" className="size-3.5 text-foreground" />,
  "approval-responded": <CheckCircleIcon aria-hidden="true" className="size-3.5 text-foreground" />,
  "input-available": <ClockIcon aria-hidden="true" className="size-3.5 animate-pulse text-primary" />,
  "input-streaming": <CircleIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />,
  "output-available": <CheckCircleIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />,
  "output-denied": <XCircleIcon aria-hidden="true" className="size-3.5 text-destructive" />,
  "output-error": <XCircleIcon aria-hidden="true" className="size-3.5 text-destructive" />,
  interrupted: <MinusCircleIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />,
};

export const getStatusBadge = (status: ToolDisplayState) => (
  <Badge
    className={cn(
      "gap-1 rounded-sm px-1.5 py-0 text-xs font-normal",
      status === "output-error" || status === "output-denied"
        ? "bg-destructive/15 text-destructive"
        : "bg-secondary text-secondary-foreground"
    )}
    variant="secondary"
  >
    {statusIcons[status]}
    {statusLabels[status]}
  </Badge>
);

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
        "flex w-full items-center justify-between gap-3 p-2.5 text-left transition-colors hover:bg-secondary/50",
        className
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 text-muted-foreground">
          {icon ?? <WrenchIcon aria-hidden="true" className="size-4" />}
        </span>
        <span className="min-w-0 truncate font-medium text-sm">
          {title ?? derivedName}
        </span>
        {badge}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {meta}
        {getStatusBadge(state)}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
        />
      </div>
    </CollapsibleTrigger>
  );
};

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      "space-y-3 border-t p-3 text-popover-foreground outline-none",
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
