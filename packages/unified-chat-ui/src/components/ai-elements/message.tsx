"use client";

import { Button } from "../ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../ui/tooltip";
import { cn } from "../../lib/utils";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import type { UIMessage } from "ai";
import type { ComponentProps, HTMLAttributes } from "react";
import { memo } from "react";
import { desktopChatFiles } from "../../desktop-chat-files";
import { defaultComponents, defaultRehypePlugins, Streamdown } from "streamdown";

export type MessageProps = HTMLAttributes<HTMLDivElement> & {
  from: UIMessage["role"];
};

export const Message = ({ className, from, ...props }: MessageProps) => (
  <div
    className={cn(
      "group flex w-full flex-col gap-2",
      from === "user" ? "is-user ml-auto max-w-[70%] justify-end @max-[32rem]/chat:max-w-[85%]" : "is-assistant",
      className
    )}
    {...props}
  />
);

export type MessageContentProps = HTMLAttributes<HTMLDivElement>;

export const MessageContent = ({
  children,
  className,
  ...props
}: MessageContentProps) => (
  <div
    className={cn(
      "is-user:dark flex w-fit min-w-0 max-w-full flex-col gap-2 overflow-hidden text-sm leading-relaxed wrap-anywhere @max-[32rem]/chat:text-[15px] @max-[32rem]/chat:leading-[1.45]",
      "group-[.is-user]:ml-auto group-[.is-user]:rounded-2xl group-[.is-user]:bg-[var(--chat-bubble,var(--color-secondary))] group-[.is-user]:px-4 group-[.is-user]:py-3 group-[.is-user]:text-[var(--chat-bubble-foreground,var(--color-foreground))]",
      "group-[.is-assistant]:text-foreground",
      className
    )}
    {...props}
  >
    {children}
  </div>
);

export type MessageActionsProps = ComponentProps<"div">;

export const MessageActions = ({
  className,
  children,
  ...props
}: MessageActionsProps) => (
  <div className={cn("flex items-center gap-1 pointer-coarse:opacity-100 pointer-coarse:[&_button]:size-9", className)} {...props}>
    {children}
  </div>
);

export type MessageActionProps = ComponentProps<typeof Button> & {
  tooltip?: string;
  label?: string;
};

export const MessageAction = ({
  tooltip,
  children,
  label,
  variant = "ghost",
  size = "icon-sm",
  ...props
}: MessageActionProps) => {
  const button = (
    <Button size={size} type="button" variant={variant} {...props}>
      {children}
      <span className="sr-only">{label || tooltip}</span>
    </Button>
  );

  if (tooltip) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>
            <p>{tooltip}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return button;
};

export type MessageResponseProps = ComponentProps<typeof Streamdown>;

const chatLinks: NonNullable<MessageResponseProps["components"]> = {
  a: (props) => {
    const href = props.href;
    if (href && (/^\/(?!\/)/.test(href) || /^[A-Za-z]:[\\/]/.test(href)) && desktopChatFiles()) {
      return <button type="button" title={href} className="wrap-anywhere text-left text-primary underline"
        onClick={() => void desktopChatFiles()?.revealChatFile(href)}>{props.children}</button>;
    }
    return <defaultComponents.a {...props} />;
  },
};

const streamdownPlugins = { cjk, code };

// Streamdown's defaults minus `raw`: message text is agent-written markdown, so
// `<Tag>` in it stays literal text instead of being parsed (and stripped) as HTML.
const chatRehypePlugins = [defaultRehypePlugins.sanitize, defaultRehypePlugins.harden];

export const MessageResponse = memo(
  ({ className, ...props }: MessageResponseProps) => (
    <Streamdown
      className={cn(
        "size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
        className
      )}
      components={chatLinks}
      plugins={streamdownPlugins}
      rehypePlugins={chatRehypePlugins}
      {...props}
    />
  ),
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children &&
    nextProps.isAnimating === prevProps.isAnimating
);

MessageResponse.displayName = "MessageResponse";
