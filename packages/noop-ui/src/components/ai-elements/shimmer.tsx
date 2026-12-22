"use client";

import { cn } from "../../lib/utils";
import type { CSSProperties, ElementType } from "react";
import { memo } from "react";

export interface TextShimmerProps {
  children: string;
  as?: ElementType;
  className?: string;
  duration?: number;
  spread?: number;
}

// A highlight sweeping across muted text (CSS keyframe `shimmer` in the package stylesheet).
const ShimmerComponent = ({
  children,
  as: Component = "p",
  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) => (
  <Component
    className={cn(
      "ucu:relative ucu:inline-block ucu:animate-shimmer ucu:bg-[length:250%_100%,auto] ucu:bg-clip-text ucu:text-transparent ucu:motion-reduce:animate-none",
      "ucu:[background-position:100%_center] ucu:[--bg:linear-gradient(90deg,#0000_calc(50%-var(--spread)),var(--chat-bg),#0000_calc(50%+var(--spread)))] ucu:[background-repeat:no-repeat,padding-box]",
      className
    )}
    style={
      {
        "--spread": `${(children?.length ?? 0) * spread}px`,
        animationDuration: `${duration}s`,
        backgroundImage:
          "var(--bg), linear-gradient(var(--chat-fg-muted), var(--chat-fg-muted))",
      } as CSSProperties
    }
  >
    {children}
  </Component>
);

export const Shimmer = memo(ShimmerComponent);
