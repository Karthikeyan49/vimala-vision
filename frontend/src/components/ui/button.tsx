import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 max-w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap max-sm:whitespace-normal text-center rounded-md text-sm font-medium leading-tight ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90 disabled:hover:bg-primary",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90 disabled:hover:bg-destructive",
        outline:
          "border border-primary/30 bg-primary/[0.04] text-accent-foreground hover:border-primary/60 hover:bg-primary/10 hover:text-accent-foreground dark:border-primary/45 dark:bg-primary/15 dark:hover:border-primary/70 dark:hover:bg-primary/25 disabled:hover:border-primary/30 disabled:hover:bg-primary/[0.04] disabled:hover:text-accent-foreground dark:disabled:hover:border-primary/45 dark:disabled:hover:bg-primary/15",
        destructiveOutline:
          "border border-destructive/30 bg-destructive/[0.04] text-rose-700 hover:border-destructive/60 hover:bg-destructive/15 hover:text-rose-800 dark:border-destructive/45 dark:bg-destructive/15 dark:text-rose-300 dark:hover:border-destructive/70 dark:hover:bg-destructive/25 dark:hover:text-rose-200 disabled:hover:border-destructive/30 disabled:hover:bg-destructive/[0.04] disabled:hover:text-rose-700 dark:disabled:hover:border-destructive/45 dark:disabled:hover:bg-destructive/15 dark:disabled:hover:text-rose-300",
        field:
          "border border-input bg-card text-foreground hover:border-primary/40 hover:bg-accent hover:text-accent-foreground disabled:hover:border-input disabled:hover:bg-card disabled:hover:text-foreground",
        secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80 disabled:hover:bg-secondary",
        ghost: "hover:bg-accent hover:text-accent-foreground disabled:hover:bg-transparent disabled:hover:text-current",
        link: "text-primary underline-offset-4 hover:underline disabled:hover:no-underline",
      },
      size: {
        default: "h-10 max-sm:h-auto max-sm:min-h-10 px-4 py-2",
        sm: "h-9 max-sm:h-auto rounded-md px-3 py-1.5",
        lg: "h-11 max-sm:h-auto max-sm:min-h-11 rounded-md px-8 py-2",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
